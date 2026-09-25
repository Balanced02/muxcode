// Mock: live per-agent activity (conversations.watchAgents / unwatchAgents, the session.agentActivity event) for the Agents views.
// Placeholder data only (Harbor paths under /Users/alex, no real labels or ids). Browser-only: no node/electron imports.
//
// It does not invent AgentActivity objects: each running agent plays a short scripted transcript — the same assistant `tool_use` /
// user `tool_result` records a real sub-agent writes (TF 5.8) — through the shared reducer main uses, so dev mode shows exactly the
// states, previews and test summaries the real watcher would. Like main, it runs only while something watches, and emits at most
// once per tick (well under main's 4 a second).
//
// Like main (§5.8f), it then decorates a copy of each view — never the fold: a WebFetch preview gets a page picture (loading for one
// advance after the call opened, then ready with the mock's own drawn page; a local address blocked; everything blocked 'off' when
// the mock settings turn snapshots off), and a Read preview its lines from the step's file, or hidden for a secret-looking file.

import {
  READ_LINE_CHARS, agentActivityView, applyAgentRecord, createAgentActivityFold, readWindowRange, type AgentActivity, type AgentActivityFold,
  type PageSnapshotRef, type ReadContent,
} from '@shared/transcript/agentActivity';
import type { MockContext } from './context';
import { mockPageImage } from './snapshotImage';

/** How often the mock advances the running agents (one record each, staggered) and emits. */
const TICK_MS = 900;

/**
 * `stalled`: one Read four minutes ago, then nothing — past the 180 s watchdog, so the fold reads `idle` (a quiet agent).
 * `research`: a web search, a fetched page (its picture loads, then "What Claude found"), a read with its lines, a grep, a fetch of a
 * local address (not loaded) and a read of a secrets file (hidden) — every monitor enrichment of §5.8f.
 */
export type MockAgentScript = 'explore' | 'tests' | 'implement' | 'verify' | 'stalled' | 'research';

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
  | {
    tool: string; input: Record<string, unknown>; result: string; isError?: boolean;
    /** Advances the call stays open before its result lands (a slow fetch). */
    hold?: number;
    /** A Read's file as it is "on disk": the mock's stand-in for main's readWindow (the result is built from it). */
    file?: string[];
    /** A WebFetch page's title in the mock's picture of it. */
    page?: string;
  };

interface AgentRun {
  fold: AgentActivityFold;
  script: MockAgentScript;
  step: number;
  /** The tool_use id of the call this agent has open (its result lands on the next advance). */
  open?: string;
  /** Advances the open call has been held. */
  held: number;
  finished: boolean;
  /** Advances so far, and the one each WebFetch opened on (its picture is `loading` until the next). */
  advances: number;
  pages: Map<string, { openedAt: number; title: string }>;
  /** Each Read's lines, taken when the call opened (as main reads them when the call appears). */
  reads: Map<string, ReadContent>;
}

const SECRET_NAME = /(^|\/)\.env(\.[^/]*)?$|\.(pem|key|p12)$|(^|\/)id_(rsa|ed25519)/i;
const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|[^.]+|.+\.(local|lan|internal|localhost))$/i;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** A Read's lines as main's readWindow would give them: the window around the range, from the step's file. */
function mockReadContent(filePath: string, offset: unknown, file: string[] | undefined): ReadContent | undefined {
  if (SECRET_NAME.test(filePath)) return { state: 'hidden', reason: 'secret' };
  if (!file) return undefined;
  const start = typeof offset === 'number' && offset >= 1 ? Math.floor(offset) : undefined;
  const { first, last } = readWindowRange(start, file.length);
  const lines = file.slice(first - 1, Math.max(first - 1, last)).map((l) => (l.length > READ_LINE_CHARS ? `${l.slice(0, READ_LINE_CHARS - 1)}…` : l));
  return { state: 'lines', firstLine: first, lines, totalLines: file.length };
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
    run.advances++;
    if ('think' in step) {
      apply(run, assistant(agentId, [{ type: 'thinking', thinking: step.think, signature: 'sig' }], null));
      run.step++;
    } else if (!run.open) {
      const id = `toolu_mock_${++seq}`;
      run.open = id;
      run.held = 0;
      apply(run, assistant(agentId, [{ type: 'tool_use', id, name: step.tool, input: step.input }], 'tool_use'));
      if (step.tool === 'WebFetch') run.pages.set(id, { openedAt: run.advances, title: step.page ?? 'Berth pricing guide' });
      if (step.tool === 'Read') {
        const content = mockReadContent(String(step.input.file_path ?? ''), step.input.offset, step.file);
        if (content) run.reads.set(id, content);
      }
    } else if (run.held < (step.hold ?? 0)) {
      run.held++;
    } else {
      apply(run, user(agentId, [{ tool_use_id: run.open, type: 'tool_result', content: step.result, ...(step.isError ? { is_error: true } : {}) }]));
      run.open = undefined;
      run.step++;
    }
  };

  /** A page picture as main would report it for this call now (PageSnapshots + the watcher's rules). */
  const pictureOf = (run: AgentRun, toolUseId: string, url: string): PageSnapshotRef | undefined => {
    const page = run.pages.get(toolUseId);
    if (!page) return undefined;
    if (ctx.data.settings.agentPageSnapshots === false) return { state: 'blocked', reason: 'off' };
    const host = hostOf(url);
    if (!/^https?:/i.test(url)) return { state: 'blocked', reason: 'scheme' };
    if (!host || LOCAL_HOST.test(host)) return { state: 'blocked', reason: 'local' };
    const id = toolUseId.replace(/[^0-9a-f]/g, '').padStart(32, '0').slice(-32);
    if (run.advances <= page.openedAt) return { state: 'loading', id };
    return { state: 'ready', id, src: mockPageImage(page.title, host.replace(/^www\./, '')), width: 1024, height: 640 };
  };

  /** Main's decoration (§5.8f), on a copy: the fold's own objects are never touched. */
  const decorate = (run: AgentRun, a: AgentActivity): AgentActivity => {
    const c = a.current;
    const p = c?.preview;
    if (!c || !p) return a;
    if (p.kind === 'web') {
      const snapshot = pictureOf(run, c.toolUseId, p.url);
      return snapshot ? { ...a, current: { ...c, preview: { ...p, snapshot } } } : a;
    }
    if (p.kind === 'read') {
      const content = run.reads.get(c.toolUseId);
      return content ? { ...a, current: { ...c, preview: { ...p, content } } } : a;
    }
    return a;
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
        run = {
          fold: createAgentActivityFold(a.agentId, a.runId), script: a.script, step: 0, held: 0, finished: false, advances: 0,
          pages: new Map(), reads: new Map(),
        };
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
    return [...runs.values()].map((r) => decorate(r, agentActivityView(r.fold, now))).sort((a, b) => b.updatedAt - a.updatedAt);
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
// Files "on disk" for the mock's reads (Harbor placeholder code): the Read results and main's read windows both come from these.
const AVAILABILITY_TS = [
  "import { queue } from './queue';", "import type { Slot } from '../model';", '',
  'export async function syncAvailability(slots: Slot[]) {', '  const pending = slots.filter((s) => s.dirty);',
  '  if (pending.length === 0) return;', '  await queue.push(pending);', '}',
];
const QUEUE_TS = [
  "import { send } from './transport';", "import type { Slot } from '../model';", '',
  '/** How many times a slot is retried before it is parked. */', 'const MAX_TRIES = 5;', '',
  '/** Backoff between tries, in ms. */', 'function backoff(attempt: number): number {', '  return Math.min(30_000, 500 * 2 ** attempt);', '}', '',
  'export const queue = {', '  async push(slots: Slot[]) {', '    for (const s of slots) await send(s);', '  },',
  '  async retry(slot: Slot, attempt = 0) {', '    if (attempt >= MAX_TRIES) return park(slot);', '    await wait(backoff(attempt));',
  '    return send(slot);', '  },', '};', '',
  'function wait(ms: number) {', '  return new Promise((r) => setTimeout(r, ms));', '}', '',
  'function park(slot: Slot) {', "  console.warn('parked', slot.id);", '}',
];
const DUES_TS = [
  "import type { Berth, Season } from '../model';", "import { seasonOf } from '../lib/seasons';", '',
  '/** Nightly harbour dues per metre of berth length, by season. */', 'const RATE_PER_METRE: Record<Season, number> = {',
  '  high: 3.5,', '  low: 2.5,', '};', '',
  'export function duesFor(berth: Berth, night: Date): number {', '  const season = seasonOf(night);',
  '  const base = berth.length * RATE_PER_METRE[season];', '  const power = berth.power ? 2 : 0;', '  return Math.round(base + power);', '}', '',
  'export function duesReport(berths: Berth[], nights: Date[]) {', '  return berths.map((berth) => ({', '    berth: berth.id,',
  '    total: nights.reduce((sum, night) => sum + duesFor(berth, night), 0),', '  }));', '}', '',
  '/** Dues for a visiting boat that has no berth record yet. */', 'export function visitorDues(length: number, night: Date): number {',
  "  return duesFor({ id: 'visitor', length, power: false } as Berth, night);", '}',
];

/** The CLI's WebSearch result text (TF 5.16): the query line, the links as JSON, a commentary block, and the reminder. */
const SEARCH_RESULT = 'Web search results for query: "harbor berth pricing"\n\n'
  + 'Links: [{"title":"Berth pricing guide","url":"https://docs.example.com/berths"},{"title":"Harbor fees","url":"https://example.org/fees"},'
  + '{"title":"Marina rates","url":"https://www.example.net/rates"}]\n\n'
  + 'The berth pricing guide lists nightly rates by length.\n\n'
  + 'REMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.';

function mockScripts(cwd: string): Record<MockAgentScript, Step[]> {
  const numbered = (start: number, lines: string[]) => lines.map((l, i) => `${String(start + i).padStart(6)}\t${l}`).join('\n');
  /** A Read of `file` (offset, limit as the CLI takes them), its result the numbered lines it returns. */
  const read = (path: string, file: string[], offset?: number, limit?: number): Step => {
    const from = offset ?? 1;
    const to = Math.min(file.length, limit != null ? from + limit - 1 : file.length);
    return {
      tool: 'Read', input: { file_path: `${cwd}/${path}`, ...(offset != null ? { offset } : {}), ...(limit != null ? { limit } : {}) },
      result: numbered(from, file.slice(from - 1, to)), file,
    };
  };
  const vitest = (files: string, tests: string, rows = ' ✓ src/sync/queue.test.ts (6 tests) 14ms\n ✓ src/sync/migration.test.ts (4 tests) 9ms') =>
    ` RUN  v3.2.4 ${cwd}\n\n${rows}\n\n Test Files  ${files}\n      Tests  ${tests}\n   Start at  10:12:01\n   Duration  412ms`;
  return {
    explore: [
      { think: 'Looking for where availability is synced before reading anything.' },
      { tool: 'Grep', input: { pattern: 'syncAvailability', path: `${cwd}/src`, output_mode: 'files_with_matches' },
        result: `Found 3 files\n${cwd}/src/sync/availability.ts\n${cwd}/src/sync/queue.ts\n${cwd}/src/screens/CarerHome.tsx` },
      read('src/sync/availability.ts', AVAILABILITY_TS, 1, 60),
      { tool: 'Glob', input: { pattern: 'src/sync/**/*.test.ts' }, result: `${cwd}/src/sync/availability.test.ts\n${cwd}/src/sync/queue.test.ts` },
      { think: 'The queue owns retries; the module itself is thin.' },
      read('src/sync/queue.ts', QUEUE_TS, 12, 10),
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
    research: [
      { tool: 'WebSearch', input: { query: 'harbor berth pricing' }, result: SEARCH_RESULT, hold: 1 },
      { think: 'The berth pricing guide should list nightly rates by length.' },
      { tool: 'WebFetch', input: { url: 'https://docs.example.com/berths', prompt: 'What does a 12 m berth cost per night?' },
        page: 'Berth pricing guide', hold: 2,
        result: 'A **12 m berth** costs 42 per night in high season.\n\n- Low season: 30 per night\n- Power hook-up included' },
      { think: 'Rates are by length. The dues report should agree with them.' },
      read('src/reports/dues.ts', DUES_TS, 10, 6),
      { think: 'duesFor is the one place the rate is applied; check who calls it.' },
      { tool: 'Grep', input: { pattern: 'duesFor', path: `${cwd}/src`, output_mode: 'content', '-n': true },
        result: [
          `${cwd}/src/reports/dues.ts:10:export function duesFor(berth: Berth, night: Date): number {`,
          `${cwd}/src/reports/dues.ts:20:    total: nights.reduce((sum, night) => sum + duesFor(berth, night), 0),`,
          `${cwd}/src/reports/dues.ts:26:  return duesFor({ id: 'visitor', length, power: false } as Berth, night);`,
          `${cwd}/src/screens/BerthDetail.tsx:48:  const tonight = duesFor(berth, new Date());`,
          `${cwd}/src/reports/dues.test.ts:8:    expect(duesFor(berth(12), highNight)).toBe(42);`,
        ].join('\n') },
      { think: 'The admin page may list the current rates.' },
      { tool: 'WebFetch', input: { url: 'http://localhost:3000/admin', prompt: 'Read the admin rates page.' }, isError: true,
        result: '<tool_use_error>WebFetch cannot fetch localhost or other hostnames without a dot.</tool_use_error>' },
      { tool: 'Read', input: { file_path: `${cwd}/.env` }, result: '     1\tHARBOR_MODE=placeholder' },
      { think: 'The guide and the report agree: a 12 m berth is 42 a night in high season.' },
    ],
  };
}
