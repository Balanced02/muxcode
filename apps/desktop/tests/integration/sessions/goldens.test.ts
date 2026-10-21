// The Claude golden traces (grok design D6; ARCHITECTURE §7 FAKE_CLAUDE_STDIN_LOG): for each scenario, what the CLI was spawned with,
// every stdin line it received, the MuxEvents SessionManager emitted and the conversation records the store emitted (what the renderer
// gets as conversation.updated and conversations.json holds), normalised and compared byte for byte with goldens/<name>.json.
// They are the proof that a change elsewhere (a second provider beside Claude) left Claude's path exactly as it was: a diff here is a
// behaviour change, to be explained, never re-recorded to make a test pass. `UPDATE_GOLDENS=1 npx vitest run
// tests/integration/sessions/goldens.test.ts` rewrites them (on purpose only, and the diff reviewed).
//
// Normalisation, so a run on any Mac at any time gives the same bytes:
//   - uuids, and the fake's random toolu_/msg_/req_/prompt_ ids, become placeholders numbered by first appearance (spawns, stdin, events,
//     conversations);
//   - the temp HOME, the repository's temp dir (and their project slugs) and the tmpdir become <home>, <git>, <slug:…> and <tmp>;
//   - epoch-ms and epoch-s times, durations and pids become "<ts>", "<ts-s>", "<ms>" and "<pid>" (the key stays: its presence is pinned);
//   - assistant text and thinking still streaming are dropped (how many ~30 fps flushes a reply takes is timing, not behaviour); every
//     other item is kept, one entry per item, and an item sent again unchanged is not repeated. The committed text is kept whole;
//   - session.state is kept as the keys that changed since that session's previous state (the first one whole);
//   - summaries.changed is dropped: it is debounced (SUMMARIES_DEBOUNCE_MS), so how many go out is timing. Every other event is kept;
//   - conversations: every record the store emitted ('conversation', which services.ts sends as conversation.updated), whole, in the
//     order the store emitted them, kept apart from `events` (the store emits it, not SessionManager). A record equal to that
//     conversation's previous one once times are masked (a touch that only bumped updatedAt) is not repeated. So every key of a stored
//     Conversation and Segment, and each step of the segment bookkeeping (appended, ended, reopened, forked), is pinned.
// Each step settles (no event, no record, no stdin line and no unanswered control request for QUIET_MS) before the next, and a turn a
// spawn or a result sets going is held in the fake (FAKE_CLAUDE_HOLD_TURNS) until the get_settings / get_context_usage round-trips that
// race it are done: the order is the code's, not the scheduler's.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import type { Conversation, LiveSessionState } from '@shared/models';
import { ClaudeProcess } from '../../../src/main/claude/ClaudeProcess';
import { projectSlug, setScenario } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

const GOLDENS = path.join(__dirname, 'goldens');
const UPDATE = process.env.UPDATE_GOLDENS === '1';
/** How long nothing may happen, with no control request waiting for its answer, before a step counts as settled. */
const QUIET_MS = 200;

let H: Harness;
let stdinLog: string;
let holdFile: string;
/** Control requests sent and not answered yet (any process). */
let inflight = 0;
/** Every conversation record the store emitted, in order. */
let records: Conversation[];

beforeEach(async () => {
  H = await makeHarness();
  stdinLog = H.h.path('stdin.log');
  holdFile = H.h.path('hold-turns');
  H.extraEnv.FAKE_CLAUDE_STDIN_LOG = stdinLog;
  H.extraEnv.FAKE_CLAUDE_HOLD_TURNS = holdFile;
  inflight = 0;
  records = [];
  // As services.ts sends them on as conversation.updated: the store emits a copy synchronously from each change, so the order is the code's.
  H.store.on('conversation', (c: Conversation) => void records.push(c));
  // Counted on a branch of the request's own promise, which the caller still gets: no await is added, so no ordering moves.
  const request = ClaudeProcess.prototype.request;
  vi.spyOn(ClaudeProcess.prototype, 'request').mockImplementation(function (this: ClaudeProcess, ...args: Parameters<ClaudeProcess['request']>) {
    const p = request.apply(this, args);
    inflight += 1;
    p.then(() => { inflight -= 1; }, () => { inflight -= 1; });
    return p;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await H.cleanup();
});

type Kind<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;
const ofKind = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) => items.filter((i): i is Kind<K> => i.kind === kind);
const results = (id: string) => ofKind(H.items(id), 'turn_result').length;
const stdinBytes = () => (fs.existsSync(stdinLog) ? fs.statSync(stdinLog).size : 0);
/** The events a golden keeps (everything but the debounced summaries). */
const kept = (e: MuxEvent) => e.type !== 'summaries.changed';

/** Waits until no kept event, no conversation record and no stdin line has arrived for QUIET_MS, and every control request has its answer. */
async function settle(): Promise<void> {
  const mark = () => `${H.events.filter(kept).length}:${records.length}:${stdinBytes()}:${inflight}`;
  let last = mark();
  let since = Date.now();
  const start = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 20));
    const now = mark();
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (inflight === 0 && Date.now() - since >= QUIET_MS) return;
    if (Date.now() - start > 15_000) throw new Error('the session never settled');
  }
}

/** Waits for `n` turn results and a settled phase, then settles. */
async function turns(id: string, n: number, phase: LiveSessionState['phase'] = 'idle'): Promise<void> {
  await H.waitFor(() => results(id) >= n && H.state(id)?.phase === phase, `${n} turn result(s) and phase ${phase}`);
  await settle();
}

/** Holds the fake's next turns until `step` and everything it set going (a spawn's get_settings, a result's get_context_usage) settle. */
async function held(step: () => Promise<unknown>): Promise<void> {
  fs.writeFileSync(holdFile, '');
  try {
    await step();
    await settle();
  } finally {
    fs.rmSync(holdFile, { force: true });
  }
}

/** Sends (held), then waits for the turn: the `n`th result and `phase`. */
async function say(id: string, text: string, n: number, phase: LiveSessionState['phase'] = 'idle'): Promise<void> {
  await held(() => H.sm.send(id, text));
  await turns(id, n, phase);
}

async function asked(id: string): Promise<LiveSessionState['pendingPermissions'][number]> {
  const req = await H.waitFor(() => {
    const s = H.state(id);
    return s?.phase === 'requires_action' && s.pendingPermissions.length === 1 ? s.pendingPermissions[0] : undefined;
  }, 'a permission request');
  await settle();
  return req;
}

/** A slow turn streaming its first word, then holding for 20 s: what is cut or queued behind it never depends on timing. */
async function holdingTurn(id: string, text: string): Promise<void> {
  H.extraEnv.FAKE_CLAUDE_SLOW_MS = '20000';
  H.extraEnv.FAKE_CLAUDE_SLOW_TICK_MS = '20000';
  setScenario(H.defaultProfile.dir, 'slow');
  await held(() => H.sm.send(id, text));
  await H.waitFor(() => ofKind(H.items(id), 'assistant_text').some((i) => i.streaming), 'the slow reply streaming');
  await settle();
  setScenario(H.defaultProfile.dir, null);
}

// ---------------------------------------------------------------------------------------------------------------
// the trace

interface Trace {
  scenario: string;
  spawns: unknown[];
  stdin: unknown[];
  events: unknown[];
  conversations: unknown[];
}

function trace(scenario: string): Trace {
  // The spawn as the fake logged it (FAKE_CLAUDE_LOG), less its pid, the harness's own FAKE_* switches and what macOS sets in a process
  // as it starts (__CF_USER_TEXT_ENCODING: no env MuxCode builds carries it).
  const spawns = H.log().map((l) => ({
    argv: l.argv, cwd: l.cwd, CLAUDE_CONFIG_DIR: l.CLAUDE_CONFIG_DIR, CLAUDE_CODE_ENTRYPOINT: l.CLAUDE_CODE_ENTRYPOINT, hasUser: l.hasUser,
    hasHome: l.hasHome, leakedKeys: l.leakedKeys, effort: l.effort, permissionMode: l.permissionMode, allowBypass: l.allowBypass,
    envKeys: l.envKeys.filter((k) => !k.startsWith('FAKE_') && !k.startsWith('__CF_')),
  }));
  const raw = fs.existsSync(stdinLog) ? fs.readFileSync(stdinLog, 'utf8') : '';
  const stdin = raw.split('\n').slice(0, -1).map((line) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      return { unparsable: line };
    }
  });
  return normalise({ scenario, spawns, stdin, events: canonicalEvents(H.events), conversations: canonicalConversations(records) });
}

/** Each record whole, unless it equals that conversation's previous one once epoch-ms times are masked (an updatedAt bump alone). */
function canonicalConversations(all: Conversation[]): unknown[] {
  const out: unknown[] = [];
  const last = new Map<string, string>();
  const timeless = (c: Conversation) => JSON.stringify(c, (_k, v: unknown) => (typeof v === 'number' && v >= 1e12 && v < 1e14 ? 0 : v));
  for (const c of all) {
    const json = timeless(c);
    if (last.get(c.id) === json) continue;
    last.set(c.id, json);
    out.push(c);
  }
  return out;
}

/** Streaming text dropped, items one per entry and only when changed, states as what changed. */
function canonicalEvents(events: MuxEvent[]): unknown[] {
  const out: unknown[] = [];
  const lastItem = new Map<string, string>();
  const lastState = new Map<string, Record<string, unknown>>();
  const lastBackground = new Map<string, string>();
  const streaming = (i: ChatItem) => (i.kind === 'assistant_text' || i.kind === 'thinking') && i.streaming === true;
  for (const e of events) {
    if (!kept(e)) continue;
    if (e.type === 'session.items') {
      if (e.reset || e.removedIds?.length || e.earlier) {
        // A whole-history event (open, a refresh) or a retraction is one event: kept as it is, its streaming items aside.
        const items = e.items.filter((i) => !streaming(i));
        if (e.reset) for (const k of [...lastItem.keys()]) if (k.startsWith(`${e.conversationId}\n`)) lastItem.delete(k);
        for (const i of items) lastItem.set(`${e.conversationId}\n${i.id}`, JSON.stringify(i));
        out.push({ ...e, items });
        continue;
      }
      for (const item of e.items) {
        if (streaming(item)) continue;
        const key = `${e.conversationId}\n${item.id}`;
        const json = JSON.stringify(item);
        if (lastItem.get(key) === json) continue;
        lastItem.set(key, json);
        out.push({ type: 'session.items', conversationId: e.conversationId, item });
      }
      continue;
    }
    if (e.type === 'session.state') {
      const id = e.state.conversationId;
      // A key set to undefined (a window forgotten on a switch) is a key the state no longer has, as the renderer reads it.
      const next = JSON.parse(JSON.stringify(e.state)) as Record<string, unknown>;
      const prev = lastState.get(id);
      lastState.set(id, next);
      if (!prev) {
        out.push({ type: 'session.state', conversationId: id, state: next });
        continue;
      }
      const set: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(next)) if (JSON.stringify(prev[k]) !== JSON.stringify(v)) set[k] = v;
      const unset = Object.keys(prev).filter((k) => !(k in next));
      if (!Object.keys(set).length && !unset.length) continue;
      out.push({ type: 'session.state', conversationId: id, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) });
      continue;
    }
    if (e.type === 'session.background') {
      const json = JSON.stringify(e.tasks);
      if (lastBackground.get(e.conversationId) === json) continue;
      lastBackground.set(e.conversationId, json);
    }
    out.push(e);
  }
  return out;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const RANDOM_ID_RE = /\b(toolu|msg|req|prompt)_[A-Za-z0-9]{6,}/g;
const ISO_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;
const DURATION_KEYS = new Set(['durationMs', 'duration_ms', 'duration_api_ms', 'elapsedMs']);

/** Placeholders for everything a run, a Mac or the clock decides (see the header). */
function normalise(t: Trace): Trace {
  const ids = new Map<string, string>();
  const counts = new Map<string, number>();
  const placeholder = (kind: string, value: string) => {
    let p = ids.get(value);
    if (!p) {
      const n = (counts.get(kind) ?? 0) + 1;
      counts.set(kind, n);
      p = `<${kind}-${n}>`;
      ids.set(value, p);
    }
    return p;
  };
  const dirs: [string, string][] = [];
  const addDir = (dir: string, name: string) => {
    for (const d of new Set([dir, fs.realpathSync.native(dir)])) {
      dirs.push([d, `<${name}>`]);
      dirs.push([projectSlug(d), `<slug:${name}>`]);
    }
  };
  addDir(H.gitFx.dir, 'git');
  addDir(H.home, 'home');
  addDir(os.tmpdir(), 'tmp');
  dirs.sort((a, b) => b[0].length - a[0].length);
  const str = (s: string) => {
    let v = s;
    for (const [d, name] of dirs) v = v.split(d).join(name);
    return v
      .replace(UUID_RE, (u) => placeholder('uuid', u.toLowerCase()))
      .replace(RANDOM_ID_RE, (m, kind: string) => placeholder(kind, m))
      .replace(ISO_RE, '<iso>');
  };
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') return str(v);
    if (typeof v === 'number') {
      if (key === 'pid') return '<pid>';
      if (key && DURATION_KEYS.has(key)) return '<ms>';
      if (v >= 1e12 && v < 1e14) return '<ts>';
      if (v >= 1e9 && v < 1e10 && Number.isInteger(v)) return '<ts-s>';
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) o[str(k)] = walk(x, k);
      return o;
    }
    return v;
  };
  return {
    scenario: t.scenario, spawns: walk(t.spawns) as unknown[], stdin: walk(t.stdin) as unknown[], events: walk(t.events) as unknown[],
    conversations: walk(t.conversations) as unknown[],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// compare

/** A line diff (LCS) with three lines of context: what changed, readable in a test report. */
function lineDiff(expected: string, actual: string): string {
  const a = expected.split('\n');
  const b = actual.split('\n');
  const n = a.length;
  const m = b.length;
  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const ops: { op: ' ' | '-' | '+'; line: string; at: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) ops.push({ op: ' ', line: a[i++]!, at: j++ });
    else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) ops.push({ op: '+', line: b[j]!, at: j++ });
    else ops.push({ op: '-', line: a[i++]!, at: j });
  }
  const show = new Set<number>();
  ops.forEach((o, k) => {
    if (o.op !== ' ') for (let c = Math.max(0, k - 3); c <= Math.min(ops.length - 1, k + 3); c++) show.add(c);
  });
  const out: string[] = [];
  let prev = -2;
  ops.forEach((o, k) => {
    if (!show.has(k)) return;
    if (k !== prev + 1) out.push(`@@ line ${o.at + 1} of the actual trace @@`);
    out.push(`${o.op} ${o.line}`);
    prev = k;
  });
  return out.join('\n');
}

function compare(t: Trace): void {
  const file = path.join(GOLDENS, `${t.scenario}.json`);
  const actual = `${JSON.stringify(t, null, 2)}\n`;
  if (UPDATE) {
    fs.mkdirSync(GOLDENS, { recursive: true });
    fs.writeFileSync(file, actual);
    return;
  }
  if (!fs.existsSync(file)) throw new Error(`No golden for "${t.scenario}": run UPDATE_GOLDENS=1 to record goldens/${t.scenario}.json`);
  const expected = fs.readFileSync(file, 'utf8');
  if (actual !== expected) {
    throw new Error(`The Claude trace "${t.scenario}" differs from goldens/${t.scenario}.json (- golden, + this run):\n${lineDiff(expected, actual)}`);
  }
}

/** Every scenario's name, in the order they are declared (each one is goldens/<name>.json). */
const SCENARIOS: string[] = [];

/** One golden: the steps run on a fresh harness, then everything settles and the trace is compared. */
function golden(name: string, steps: () => Promise<void>, timeoutMs = 30_000): void {
  SCENARIOS.push(name);
  it(name, async () => {
    await steps();
    await settle();
    compare(trace(name));
  }, timeoutMs);
}

// ---------------------------------------------------------------------------------------------------------------
// scenarios

describe('Claude golden traces', () => {
  golden('send', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await say(conv.id, 'Remember the codeword PAPAYA-42', 1);
    await say(conv.id, 'Second message', 2);
  });

  golden('queue', async () => {
    // The first turn waits on its Write ask (a turn still running, with no clock in it); the message sent meanwhile is MuxCode's to hold.
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await held(() => H.sm.send(conv.id, 'Create the output file'));
    const req = await asked(conv.id);
    setScenario(H.defaultProfile.dir, null);
    await H.sm.send(conv.id, 'Also update the README');
    await settle();
    await held(async () => {
      await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow' });
      await H.waitFor(() => results(conv.id) >= 1, 'the first turn');
    });
    await turns(conv.id, 2);
  });

  golden('send-now', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await holdingTurn(conv.id, 'Take your time');
    await held(async () => {
      await H.sm.send(conv.id, 'Stop, fix the build first', { interrupt: true });
      await H.waitFor(() => results(conv.id) >= 1, 'the cut turn');
    });
    await turns(conv.id, 2);
  });

  golden('interrupt', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await holdingTurn(conv.id, 'Take your time');
    await H.sm.interrupt(conv.id);
    await turns(conv.id, 1);
  });

  golden('permission-allow', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await held(() => H.sm.send(conv.id, 'Create the output file'));
    const req = await asked(conv.id);
    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow' });
    await turns(conv.id, 1);
  });

  golden('permission-deny', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await held(() => H.sm.send(conv.id, 'Create the output file'));
    const req = await asked(conv.id);
    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'deny', message: 'Not now' });
    await turns(conv.id, 1);
  });

  golden('permission-always', async () => {
    setScenario(H.defaultProfile.dir, 'permission');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await held(() => H.sm.send(conv.id, 'Create the output file'));
    const req = await asked(conv.id);
    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow', updatedPermissions: req.suggestions });
    await turns(conv.id, 1);
  });

  golden('ask-user-question', async () => {
    setScenario(H.defaultProfile.dir, 'question');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await held(() => H.sm.send(conv.id, 'Plan the berth planner sign-in'));
    const req = await asked(conv.id);
    const [signIn, screens] = (req.input as { questions: { question: string }[] }).questions.map((q) => q.question);
    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'allow', answers: { [signIn!]: 'Harbour account', [screens!]: 'Home, Berths' } });
    await turns(conv.id, 1);
  });

  golden('plan-approve', async () => {
    setScenario(H.defaultProfile.dir, 'plan');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'plan' });
    await held(() => H.sm.send(conv.id, 'Plan the header work'));
    const req = await asked(conv.id);
    await H.sm.respondPermission(conv.id, req.requestId, {
      behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    });
    await turns(conv.id, 1);
  });

  golden('set-model', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await say(conv.id, 'Hello', 1);
    await H.sm.setModel(conv.id, 'haiku');
    await settle();
    await say(conv.id, 'Hello again', 2);
  });

  golden('set-effort', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await say(conv.id, 'Hello', 1);
    await H.sm.setEffort(conv.id, 'low');
    await settle();
    await say(conv.id, 'Hello again', 2);
  });

  golden('set-permission-mode', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await say(conv.id, 'Hello', 1);
    await H.sm.setPermissionMode(conv.id, 'acceptEdits');
    await settle();
    await say(conv.id, 'Hello again', 2);
  });

  golden('bypass-respawn', async () => {
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await say(conv.id, 'Hello', 1);
    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');
    await H.waitFor(() => H.log().length >= 2 && H.state(conv.id)?.phase === 'idle', 'the bypass respawn');
    await settle();
    await say(conv.id, 'Keep going', 2);
  });

  /** A conversation on the Team profile that remembers the codeword, then hits its session limit. */
  async function limitedOnWork(): Promise<string> {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await say(conv.id, 'Remember the codeword PAPAYA-42', 1);
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    await say(conv.id, 'Keep refactoring the header', 2, 'limited');
    setScenario(H.workProfile.dir, null);
    return conv.id;
  }

  golden('continue-full-history', async () => {
    const id = await limitedOnWork();
    await held(() => H.sm.continueOn(id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true, message: 'What was the codeword?' }));
    await turns(id, 3);
  });

  golden('continue-summary', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await say(conv.id, 'Remember the codeword PAPAYA-42', 1);
    const preview = await H.sm.handoffPreview(conv.id, H.personal.id);
    const pkg = { ...preview.package, sections: { ...preview.package.sections, next: 'Keep the header work going.' } };
    await held(() => H.sm.continueOn(conv.id, H.personal.id, { mode: 'summary', acknowledgeCrossOrg: true, package: pkg, message: 'Carry on with the header.' }));
    await turns(conv.id, 2);
  });

  golden('continue-clean', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await say(conv.id, 'Remember the codeword PAPAYA-42', 1);
    await H.sm.continueOn(conv.id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    await H.waitFor(() => H.state(conv.id)?.accountId === H.personal.id && H.state(conv.id)?.phase === 'idle', 'the target to settle');
    await settle();
    await say(conv.id, 'Fix the header overlap', 2);
  });

  golden('clear', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await say(conv.id, 'Remember the codeword PAPAYA-42', 1);
    await held(() => H.sm.clearContext(conv.id, { message: 'Now fix the header' }));
    await turns(conv.id, 2);
  });

  golden('usage-limit', async () => {
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await say(conv.id, 'Refactor the header', 1, 'limited');
  });

  golden('auth-failure', async () => {
    setScenario(H.workProfile.dir, 'auth_failed');
    const conv = await H.sm.create(H.project.id, { accountId: H.work.id });
    await say(conv.id, 'Hello', 1, 'error');
  });

  golden('crash', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await say(conv.id, 'Hello', 1);
    process.kill(H.state(conv.id)!.pid!, 'SIGKILL');
    await H.waitFor(() => H.state(conv.id)?.phase === 'error', 'phase error');
    await settle();
    await say(conv.id, 'Are you back?', 2);
  });
});

it('every golden on disk has a scenario', () => {
  // A renamed or dropped scenario must take its file with it, or a stale golden would sit there proving nothing.
  if (UPDATE) return;
  const names = fs.readdirSync(GOLDENS).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length)).sort();
  expect(names).toEqual([...SCENARIOS].sort());
});

it('every golden pins the stored conversation record', () => {
  // The records are what shows a Claude Conversation or Segment gaining, losing or changing a key (events and stdin never carry them
  // whole): a golden whose last record has no segment would pin almost nothing of what a send stores.
  if (UPDATE) return;
  for (const name of SCENARIOS) {
    const t = JSON.parse(fs.readFileSync(path.join(GOLDENS, `${name}.json`), 'utf8')) as Partial<Trace>;
    const last = t.conversations?.at(-1) as Conversation | undefined;
    expect(last?.segments.length ?? 0, name).toBeGreaterThan(0);
  }
});
