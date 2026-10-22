// The live Grok suite (grok design §12 Live, adapted to the owner's decision): MuxCode's own Grok code — the probe, GrokDriver, and one
// full SessionManager round trip on the sessions harness — against the REAL grok. Its findings are docs/technical-findings.md §10.13.
// Owner-run only: `MUXCODE_LIVE=1 MUXCODE_LIVE_GROK=1 npx vitest run tests/live/grokLive.test.ts` in apps/desktop. `npm run test:live`
// sets MUXCODE_LIVE alone, so it skips this file (as it skips grokCapture.test.ts). Re-run it on every Grok CLI bump.
//
// What it does to the owner's DEFAULT Grok home (`~/.grok`: a Grok account with `configDir: null`, GROK_HOME unset, as the owner chose):
// - grok is resolved the way the app resolves it (resolveGrokBinary on the captured login-shell env: the PATH's `grok` realpath'd to
//   `grok-native`, its `--version` run with GROK_HOME at a scratch folder, TF 10.1), or MUXCODE_LIVE_GROK_BIN as the custom path;
// - every grok process is MuxCode's own: exactly `grok agent --no-leader stdio` (D30), spawned by AcpProcess with buildChildEnv's Grok
//   recipe (TF 10.2). The one addition is GROK_MEMORY=0, as grokCapture sets it, so the run leaves no memory notes in the home;
// - the model is the cheapest listed one at its lowest effort, which MuxCode's GROK_CONFIG overlay opens session/new on (TF 10.12);
// - at most nine prompts, in fresh scratch git repos: a `/tmp/…` repo for the driver (so `/private/tmp/…` is another spelling of it),
//   a second one for step 7b's second session at once, and the harness's own project for SessionManager;
// - every request goes through an allow-list wrapped round AcpProcess: initialize, the three probe calls, session/new|resume|load|prompt|close
//   and session/cancel. Nothing else is sent — no session/set_config_option or set_model (they persist in the home, TF 10.5), no
//   set_mode, no sign-in — and a resume or load only of an id this run created, under the exact cwd it was created in;
// - it reads, of the home, only: the session folders it created (stat), its scratch cwds' own session folders (names, and their
//   prompt_history.jsonl's ids), whether trusted_folders.toml and active_sessions.json name a scratch cwd or a session of this run (a
//   boolean each), the size and mtime of config.toml, trusted_folders.toml and active_sessions.json before and after the run (stat),
//   and which folder under memory*/ changed and whether a memtrace file's pid is one of this run's (names, sizes and times; never a
//   file's content);
// - at the end it deletes only the sessions it created (`grok sessions delete <id>`), then each scratch cwd's session folder when that
//   folder did not exist before the run and holds nothing but this run's files, and checks that no such folder is left and that no grok
//   it started still runs.
// It never runs grok login, logout, setup, update or leader, never the TUI, -p, -r or -c, never reads auth.json, mcp_credentials.json or
// logs/, and never resumes an id it did not create.
//
// Its summary (key sets, booleans, methods, kinds, timings; identity values are never recorded) goes to MUXCODE_LIVE_GROK_CAPTURE_DIR
// (default <tmpdir>/muxcode-grok-live): keep it outside the repo.
//
// Options (env):
// - MUXCODE_LIVE_GROK_BIN            absolute grok binary (the app's custom path). Default: the login-shell PATH's, as the app finds it.
// - MUXCODE_LIVE_GROK_MODEL          model id. Default: the cheapest-looking model the probe lists.
// - MUXCODE_LIVE_GROK_CAPTURE_DIR    where the summary goes.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { decodeSessionsChanged, xaiUpdateOf } from '@shared/grok/wire';
import type { Account, AccountModel, BinaryInfo, EffortLevel, LiveSessionState, PermissionRequest } from '@shared/models';
import { refusedGrokSlash } from '@shared/providers';
import { createTranscriptState, type TranscriptState } from '@shared/transcript/reducer';
import { AcpProcess, AcpRequestError } from '../../src/main/acp/AcpProcess';
import type { AgentEvent, AgentExit } from '../../src/main/agent/types';
import { buildChildEnv, GROK_COMPAT_OFF } from '../../src/main/env/childEnv';
import { runShellEnvCapture } from '../../src/main/env/shellEnv';
import { GROK_AGENT_ARGS, GROK_TESTED_VERSION, resolveGrokBinary } from '../../src/main/grok/binary';
import { GROK_EFFORT_LEVELS, GROK_FRESH_SESSION_WAY_ON, GrokDriver, GrokStartError, type GrokDriverOptions } from '../../src/main/grok/GrokDriver';
import { newGrokSessionId, UUID_V7_RE } from '../../src/main/grok/ids';
import { probeGrokAccount, type GrokProbeResult } from '../../src/main/grok/probe';
import { defaultSettings } from '../../src/main/settings';
import { makeHarness, type Harness } from '../integration/sessions/harness';

// GROK_MEMORY=0 for every grok child, as grokCapture sets it (TF 10.12): the run leaves no memory notes in the owner's home. The rest of
// the env is buildChildEnv's own recipe.
vi.mock('../../src/main/env/childEnv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/env/childEnv')>();
  return {
    ...actual,
    buildChildEnv: (...args: Parameters<typeof actual.buildChildEnv>) => {
      const env = actual.buildChildEnv(...args);
      if (args[1].provider === 'grok') env.GROK_MEMORY = '0';
      return env;
    },
  };
});

const ENABLED = process.env.MUXCODE_LIVE === '1' && process.env.MUXCODE_LIVE_GROK === '1';
const PROMPT_TIMEOUT_MS = 180_000;
const STEP_TIMEOUT_MS = 600_000;
const MAX_PROMPTS = 9;   // steps 2-7 take six; 7b (two sessions on one home) takes three more
const HOME_DIR = os.homedir();
/** The owner's default Grok home: a Grok account with `configDir: null` (§0 rule 2). */
const GROK_HOME = path.join(HOME_DIR, '.grok');
const SESSIONS = path.join(GROK_HOME, 'sessions');

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------------------------------------------------------------
// Redaction: the summary holds no identity value by construction; paths and stray emails are replaced anyway.

const USER_NAME = os.userInfo().username;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function redactString(s: string): string {
  let out = s.replace(EMAIL_RE, '<redacted>').split(HOME_DIR).join('/Users/alex');
  if (USER_NAME.length >= 4) out = out.split(USER_NAME).join('alex');
  return out;
}

function redact(v: unknown): unknown {
  if (typeof v === 'string') return redactString(v);
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Json).map(([k, x]) => [k, redact(x)]));
  return v;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The wire: every grok process this run starts, what MuxCode wrote to it and what it sent back, behind an allow-list.

interface ProcRecord { label: string; cwd: string; pid?: number; proc?: AcpProcess; envGrokKeys: string[]; out: Json[]; in: Json[] }

const procs: ProcRecord[] = [];
const recOf = new WeakMap<AcpProcess, ProcRecord>();
/** Every id this run asked session/new for (before it is sent) or was answered with: the only ids it resumes and deletes. */
const createdIds = new Set<string>();
/**
 * Scratch cwd → whether its session folder existed before the run (it must not). Every one is checked and cleaned up at the end, each
 * in both spellings (`addScratchCwd`): grok keys a folder by the exact string, so `/tmp/x` and `/private/tmp/x` are two (TF 10.4).
 */
const scratchCwds = new Map<string, boolean>();
/** The scratch cwds a session may be opened in: the driver's repo, as given, and the harness's project. */
const sessionCwds = new Set<string>();
const violations: string[] = [];
let promptsSent = 0;
let nextLabel = '?';

const ALLOWED_REQUESTS: ReadonlySet<string> = new Set([
  'initialize', '_x.ai/auth/check_subscription', '_x.ai/auth/info', '_x.ai/billing',
  'session/new', 'session/resume', 'session/load', 'session/prompt', 'session/close',
]);
const ALLOWED_NOTIFICATIONS: ReadonlySet<string> = new Set(['session/cancel']);
/** The GROK_* keys a grok child may carry (TF 10.2): GROK_HOME never, for the default home. */
const ALLOWED_GROK_KEYS: ReadonlySet<string> = new Set(['GROK_DISABLE_AUTOUPDATER', 'GROK_CONFIG', 'GROK_MEMORY', ...GROK_COMPAT_OFF]);

const sessionDir = (cwd: string, sid: string) => path.join(SESSIONS, encodeURIComponent(cwd), sid);

/** `cwd` and its other spelling: the realpath (`/tmp/x` → `/private/tmp/x`) and the one without `/private` (`/private/var/…` → `/var/…`). */
function spellings(cwd: string): string[] {
  const real = fs.realpathSync(cwd);
  return [...new Set([cwd, real, real.replace(/^\/private(?=\/(?:tmp|var|etc)\/)/, '')])];
}

/** Records a scratch cwd, in every spelling, with whether its session folder existed before the run. */
function addScratchCwd(cwd: string): void {
  for (const c of spellings(cwd)) scratchCwds.set(c, fs.existsSync(path.join(SESSIONS, encodeURIComponent(c))));
}

/** Why the live suite does not send `method` (it is recorded as a violation and refused, never written), else undefined. */
function refusal(method: string, params: unknown): string | undefined {
  if (!ALLOWED_REQUESTS.has(method)) return `${method} is outside the live suite's allow-list`;
  const p = obj(params);
  if (method === 'session/new') {
    const cwd = str(p.cwd);
    if (!cwd || !sessionCwds.has(cwd)) return 'session/new outside a scratch cwd';
    if (!str(obj(p._meta).sessionId)) return 'session/new without MuxCode\'s own _meta.sessionId';
  }
  if (method === 'session/resume' || method === 'session/load') {
    const sid = str(p.sessionId);
    const cwd = str(p.cwd);
    if (!sid || !createdIds.has(sid)) return `${method} of an id this run did not create`;
    if (!cwd || !fs.existsSync(sessionDir(cwd, sid))) return `${method} with a cwd the session was not created in`;
  }
  if (method === 'session/prompt' && promptsSent >= MAX_PROMPTS) return `more than ${MAX_PROMPTS} prompts`;
  return undefined;
}

function installWire(bin: string): void {
  const realSpawn = AcpProcess.spawn;
  const realRequest = AcpProcess.prototype.request;
  const realNotify = AcpProcess.prototype.notify;
  const proto = AcpProcess.prototype as unknown as { write(m: Json): boolean; route(m: Json): void };
  const realWrite = proto.write;
  const realRoute = proto.route;
  vi.spyOn(AcpProcess, 'spawn').mockImplementation((o) => {
    if (o.binary !== bin || JSON.stringify(o.args) !== JSON.stringify(GROK_AGENT_ARGS)) {
      violations.push(`spawn of ${o.binary} ${o.args.join(' ')}`);
      throw new Error('the live suite starts only `grok agent --no-leader stdio`');
    }
    const keys = Object.keys(o.env);
    const leaked = keys.filter((k) => /^(CLAUDE|ANTHROPIC_|XAI_|GROVE_|OTEL_)/.test(k) || k === 'CODEX_HOME'
      || (k.startsWith('GROK_') && !ALLOWED_GROK_KEYS.has(k)));
    if (leaked.length > 0) violations.push(`a grok child got ${leaked.join(', ')}`);
    if (o.env.HOME !== HOME_DIR) violations.push('a grok child got another HOME');
    const rec: ProcRecord = { label: nextLabel, cwd: o.cwd, envGrokKeys: keys.filter((k) => k.startsWith('GROK_')).sort(), out: [], in: [] };
    const proc = realSpawn.call(AcpProcess, o);
    rec.pid = proc.pid;
    rec.proc = proc;
    recOf.set(proc, rec);
    procs.push(rec);
    return proc;
  });
  vi.spyOn(AcpProcess.prototype, 'request').mockImplementation(function (this: AcpProcess, method: string, params?: object, timeoutMs?: number) {
    const why = refusal(method, params);
    if (why) {
      violations.push(why);
      return Promise.reject(new AcpRequestError(`refused by the live suite: ${why}`, method, 'not_sent'));
    }
    if (method === 'session/new') createdIds.add(str(obj(obj(params)._meta).sessionId)!);
    if (method === 'session/prompt') promptsSent++;
    const sent = realRequest.call(this, method, params, timeoutMs) as Promise<unknown>;
    if (method === 'session/new') {
      sent.then((r) => {
        const sid = str(obj(r).sessionId);
        if (sid) createdIds.add(sid);
      }, () => undefined);
    }
    return sent;
  } as typeof realRequest);
  vi.spyOn(AcpProcess.prototype, 'notify').mockImplementation(function (this: AcpProcess, method: string, params?: object) {
    if (!ALLOWED_NOTIFICATIONS.has(method)) {
      violations.push(`notification ${method} is outside the live suite's allow-list`);
      return false;
    }
    return realNotify.call(this, method, params);
  });
  vi.spyOn(proto, 'write').mockImplementation(function (this: AcpProcess, m: Json) {
    recOf.get(this)?.out.push(m);
    return realWrite.call(this, m);
  });
  // Every message grok sent, as AcpProcess parsed it: notifications, its own requests, and the answers to ours.
  vi.spyOn(proto, 'route').mockImplementation(function (this: AcpProcess, m: Json) {
    recOf.get(this)?.in.push(m);
    realRoute.call(this, m);
  });
}

const methodsOut = (rec: ProcRecord): string[] => rec.out.map((m) => str(m.method) ?? `answer:${String(m.id)}`);
const sentOf = (rec: ProcRecord, method: string): Json[] => rec.out.filter((m) => m.method === method);
const receivedOf = (rec: ProcRecord, method: string): Json[] => rec.in.filter((m) => m.method === method);
/** The `sessionUpdate` kinds a process sent, in order, consecutive repeats folded (TF 10.12: params.update.sessionUpdate). */
function updateKinds(rec: ProcRecord): string[] {
  const out: string[] = [];
  for (const m of rec.in) {
    const kind = xaiUpdateOf(m.params)?.sessionUpdate;
    if (kind && out[out.length - 1] !== kind) out.push(kind);
  }
  return out;
}
/** `_x.ai/sessions/changed` yolo values for one session, in arrival order (TF 10.12). */
function yoloReports(rec: ProcRecord, sid: string): unknown[] {
  return receivedOf(rec, '_x.ai/sessions/changed').flatMap((m) => decodeSessionsChanged(m.params).upserted)
    .filter((e) => e.sessionId === sid).map((e) => e.yolo);
}
/**
 * Each live `turn_completed`'s cancellation category, oldest first, with where the frame kept it: the envelope's `params._meta`, the
 * update's own `_meta`, or the update itself (TF 10.5 says `_meta`, not whose).
 */
function cancellationCategories(rec: ProcRecord): Array<{ category: unknown; at: string }> {
  const out: Array<{ category: unknown; at: string }> = [];
  for (const m of rec.in) {
    const u = xaiUpdateOf(m.params);
    if (u?.sessionUpdate !== 'turn_completed') continue;
    const places: Array<[string, unknown]> = [
      ['params._meta', obj(obj(m.params)._meta).cancellationCategory], ['update._meta', obj(u._meta).cancellationCategory], ['update', u.cancellationCategory],
    ];
    const found = places.find(([, v]) => v !== undefined && v !== null);
    out.push(found ? { category: found[1], at: found[0] } : { category: null, at: '-' });
  }
  return out;
}
/** The `session/prompt` answers' `_meta.cancellationCategory` (TF 10.5), oldest first. */
function promptResultCategories(rec: ProcRecord): unknown[] {
  const ids = new Set(sentOf(rec, 'session/prompt').map((m) => m.id));
  return rec.in.filter((m) => m.method === undefined && ids.has(m.id)).map((m) => obj(obj(m.result)._meta).cancellationCategory ?? null);
}
/** `_x.ai/session/prompt_complete`'s cancellation categories (TF 10.5), oldest first. */
function promptCompleteCategories(rec: ProcRecord): unknown[] {
  return receivedOf(rec, '_x.ai/session/prompt_complete').map((m) => obj(m.params).cancellationCategory ?? null);
}

function alive(pid: number | undefined, group = false): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(group ? -pid : pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function until<T>(fn: () => T | undefined | null | false, what: string, timeoutMs = PROMPT_TIMEOUT_MS): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The home: what this run may look at, never a file's content outside its own scratch cwds' folders.

/** Names, sizes and mtimes under the home's memory folders (never a file's content), to tell whether the run wrote memory notes. */
function memorySnapshot(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      try {
        const st = fs.lstatSync(p);
        out.set(p, `${st.size}:${st.mtimeMs}`);
      } catch {
        continue;
      }
      if (e.isDirectory() && depth < 6) walk(p, depth + 1);
    }
  };
  for (const name of fs.existsSync(GROK_HOME) ? fs.readdirSync(GROK_HOME) : []) {
    if (/^mem/.test(name)) walk(path.join(GROK_HOME, name), 0);
  }
  return out;
}

/** The home files MuxCode must leave alone, compared by size and mtime before and after the run (stat only, never their content). */
const HOME_FILES = ['config.toml', 'trusted_folders.toml', 'active_sessions.json'] as const;

/** `<size>:<mtimeMs>` of each HOME_FILES file (null when missing): stat only. */
function homeFileStats(): Record<string, string | null> {
  return Object.fromEntries(HOME_FILES.map((f) => {
    try {
      const st = fs.statSync(path.join(GROK_HOME, f));
      return [f, `${st.size}:${st.mtimeMs}`];
    } catch {
      return [f, null];
    }
  }));
}

/** Whether a home file names any of `needles` (read in memory only; a boolean is all that is kept). */
function homeFileNames(file: string, needles: string[]): boolean | null {
  const p = path.join(GROK_HOME, file);
  if (!fs.existsSync(p)) return null;
  const text = fs.readFileSync(p, 'utf8');
  return needles.some((n) => text.includes(n) || text.includes(encodeURIComponent(n)));
}

// ---------------------------------------------------------------------------------------------------------------------------------

const writePrompt = (file: string, word: string): string => `Use your file write tool to create ${file} in the current directory containing exactly `
  + `the word ${word}. Do not use any other tool and do not read anything first. Then reply with just DONE.`;

interface Run { label: string; d: GrokDriver; events: AgentEvent[]; exits: AgentExit[]; tx: TranscriptState; rec?: ProcRecord; onAsk?: (r: PermissionRequest) => void }
type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>;
const of = <T extends AgentEvent['type']>(events: AgentEvent[], type: T): Ev<T>[] => events.filter((e): e is Ev<T> => e.type === type);
const itemsOf = <K extends ChatItem['kind']>(tx: TranscriptState, kind: K) => tx.items.filter((i): i is Extract<ChatItem, { kind: K }> => i.kind === kind);

describe.skipIf(!ENABLED)('Grok live suite: MuxCode against the real grok (TF 10.13)', () => {
  const facts: Json = {};
  const drivers: GrokDriver[] = [];
  let shellEnv: Record<string, string | undefined> = {};
  let bin = '';
  let binInfo: BinaryInfo | undefined;
  let scratchRoot = '';
  let cwdMain = '';
  let probeDir = '';
  let model = '';
  let effort: EffortLevel | undefined;
  let models: AccountModel[] = [];
  let before: GrokProbeResult | undefined;
  let memoryBefore = new Map<string, string>();
  let homeFilesBefore: Record<string, string | null> = {};
  let A: Run | undefined;
  let sidA = '';
  let H: Harness | undefined;
  let captureFile = '';
  const t0 = Date.now();

  function writeFacts(): void {
    if (captureFile) fs.writeFileSync(captureFile, `${JSON.stringify(redact(facts), null, 2)}\n`);
  }

  function makeDriver(label: string, o: Partial<GrokDriverOptions> = {}): Run {
    const run = { label, events: [] as AgentEvent[], exits: [] as AgentExit[], tx: createTranscriptState() } as Run;
    run.d = new GrokDriver({
      binary: bin, configDir: null, home: HOME_DIR, baseEnv: shellEnv, accountId: 'live-grok', mode: 'new', sessionId: newGrokSessionId(),
      grokCwd: cwdMain, permissionMode: 'default', allowBypass: false, model, ...(effort ? { effort } : {}),
      transcript: () => run.tx, segmentIndex: () => 0,
      onEvent: (e) => {
        run.events.push(e);
        if (e.type === 'ask' && run.onAsk) {
          const answer = run.onAsk;
          queueMicrotask(() => answer(e.request));
        }
      },
      onExit: (e) => run.exits.push(e),
      ...o,
    });
    drivers.push(run.d);
    return run;
  }

  async function start(run: Run): Promise<void> {
    const n = procs.length;
    nextLabel = run.label;
    await run.d.start();
    run.rec = procs.slice(n).find((r) => r.pid === run.d.pid);
  }

  let qn = 0;
  /** One prompt; resolves with its turn_ended and how long it took. */
  async function turn(run: Run, text: string): Promise<{ end: Ev<'turn_ended'>['end']; ms: number }> {
    const n = of(run.events, 'turn_ended').length;
    const t = Date.now();
    const echoed = run.d.prompt(run.tx, [{ uuid: `live-${++qn}`, text, human: true }], { segmentIndex: 0, now: Date.now() });
    expect(echoed, 'the driver took the prompt').toBeDefined();
    const ended = await until(() => of(run.events, 'turn_ended')[n], `the turn "${text.slice(0, 40)}"`);
    return { end: ended.end, ms: Date.now() - t };
  }

  function replyOf(run: Run): string {
    return itemsOf(run.tx, 'assistant_text').map((i) => i.text).join('\n');
  }

  function requireMain(): Run {
    if (!A || !sidA || !createdIds.has(sidA)) throw new Error('step 2 did not open the main session: nothing later may resume it');
    return A;
  }

  /** The cheapest-looking listed model (none "Nx the price", a fast or mini one first, else the last listed), at its lowest effort. */
  function pickModel(list: AccountModel[]): void {
    const priced = (m: AccountModel) => /\b\d+(?:\.\d+)?x the price\b/i.test(m.description ?? '');
    const candidates = list.filter((m) => !priced(m));
    const pick = process.env.MUXCODE_LIVE_GROK_MODEL
      ?? (candidates.find((m) => /fast|mini/i.test(m.value)) ?? candidates[candidates.length - 1] ?? list[0])?.value;
    if (!pick) throw new Error('the probe listed no model to pick');
    model = pick;
    const levels = list.find((m) => m.value === pick)?.supportsEffort === false ? [] : list.find((m) => m.value === pick)?.supportedEffortLevels ?? [];
    effort = GROK_EFFORT_LEVELS.find((l) => levels.includes(l));
  }

  /** The probe's facts: key sets, booleans and kinds, never an identity value. */
  function probeFacts(r: GrokProbeResult, rec: ProcRecord | undefined): Json {
    return {
      ok: r.ok, signedIn: r.signedIn, status: r.status, error: r.error, cliVersion: r.cliVersion,
      identityKeys: Object.keys(r.identity ?? {}).sort(), planLabel: r.planLabel === undefined ? null : '<redacted>', kind: r.kind,
      models: r.models?.map((m) => ({ id: m.value, efforts: m.supportedEffortLevels, isDefault: m.isDefault, priced: /x the price/i.test(m.description ?? '') })),
      commands: r.commands?.length, refusedCommandsListed: (r.commands ?? []).filter((c) => refusedGrokSlash(`/${c.name}`)).map((c) => c.name),
      windows: r.snapshot?.windows.map((w) => ({ key: w.key, label: w.label, usedPct: typeof w.usedPct, resetsAt: typeof w.resetsAt })),
      snapshotError: r.snapshot?.error, methods: rec ? methodsOut(rec) : null, exitedAfter: rec?.proc?.exited ?? null,
    };
  }

  async function probe(label: string): Promise<{ r: GrokProbeResult; rec?: ProcRecord }> {
    const n = procs.length;
    nextLabel = label;
    const r = await probeGrokAccount({ binary: bin, configDir: null, baseEnv: shellEnv, home: HOME_DIR, cwd: probeDir, accountId: 'live-grok' });
    return { r, rec: procs.slice(n)[0] };
  }

  beforeAll(async () => {
    const captureDir = process.env.MUXCODE_LIVE_GROK_CAPTURE_DIR || path.join(os.tmpdir(), 'muxcode-grok-live');
    fs.mkdirSync(captureDir, { recursive: true });
    captureFile = path.join(captureDir, `grok-live-${new Date(t0).toISOString().replace(/[:.]/g, '-')}.json`);
    // `/tmp/…` exactly as given (mkdtemp does not resolve it): `/private/tmp/…` is the other spelling of the same folder (step 6).
    scratchRoot = fs.mkdtempSync('/tmp/muxcode-grok-live-');
    cwdMain = path.join(scratchRoot, 'main');
    probeDir = path.join(scratchRoot, 'probe');
    for (const d of [cwdMain, probeDir]) fs.mkdirSync(d, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: cwdMain });
    for (const cwd of [cwdMain, probeDir, scratchRoot]) addScratchCwd(cwd);
    sessionCwds.add(cwdMain);
    memoryBefore = memorySnapshot();
    homeFilesBefore = homeFileStats();
    // The app's base env: the login shell's (§5.2), else process.env.
    const shell = process.env.SHELL || os.userInfo().shell || '/bin/zsh';
    const captured = await runShellEnvCapture({ shell });
    shellEnv = captured.env;
    facts.shellEnv = captured.source;
    const custom = process.env.MUXCODE_LIVE_GROK_BIN;
    const settings = { ...defaultSettings(HOME_DIR, () => false), ...(custom ? { grokBinary: 'custom' as const, customGrokBinaryPath: fs.realpathSync(custom) } : {}) };
    binInfo = await resolveGrokBinary(settings, { baseEnv: shellEnv, home: HOME_DIR, scratchHome: path.join(scratchRoot, 'grok-version-home') });
    bin = binInfo.path;
    installWire(bin);
  }, STEP_TIMEOUT_MS);

  afterAll(async () => {
    const report: Json = { deleted: [], removedDirs: [], left: [], errors: [] };
    const push = (k: string, v: unknown) => (report[k] as unknown[]).push(v);
    try {
      for (const d of drivers) await d.stop({ cancelWaitMs: 0, graceMs: 4_000 }).catch((e: unknown) => push('errors', `stop: ${String(e)}`));
      if (H) await H.cleanup().catch((e: unknown) => push('errors', `harness cleanup: ${String(e)}`));
      for (const rec of procs) {
        if (rec.proc && !rec.proc.exited) {
          push('errors', `${rec.label}'s grok was still running at cleanup: SIGKILL`);
          rec.proc.kill('SIGKILL');
          await rec.proc.waitForExit(2_000).catch(() => undefined);
        }
      }
      // Only this run's ids, in the default home, with MuxCode's Grok env (the sanctioned CLI delete, TF 10.4), and only one whose folder
      // is under a session cwd of this run: an id the home does not hold is never named to grok (it looks such ids up on xAI's server).
      const env = buildChildEnv(shellEnv, { configDir: null, provider: 'grok' }, { home: HOME_DIR });
      for (const sid of createdIds) {
        if (!bin) break;
        if (![...sessionCwds].some((cwd) => fs.existsSync(sessionDir(cwd, sid)))) continue;
        try {
          const out = execFileSync(bin, ['sessions', 'delete', sid], { env, cwd: scratchRoot, encoding: 'utf8', timeout: 60_000 });
          push('deleted', out.trim().split(sid).join('<sid>'));
        } catch (e) {
          push('errors', `sessions delete: ${String(e).slice(0, 300)}`);
        }
      }
      for (const [cwd, existedBefore] of scratchCwds) {
        const dir = path.join(SESSIONS, encodeURIComponent(cwd));
        if (!fs.existsSync(dir)) continue;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        const historyFile = path.join(dir, 'prompt_history.jsonl');
        const historyIds = fs.existsSync(historyFile)
          ? fs.readFileSync(historyFile, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
            try {
              return str(obj(JSON.parse(l)).session_id);
            } catch {
              return undefined;
            }
          })
          : [];
        const onlyOurs = !existedBefore
          && entries.every((e) => (e.isDirectory() ? createdIds.has(e.name) : e.isFile() && (e.name === 'prompt_history.jsonl' || e.name.endsWith('.lock'))))
          && historyIds.every((sid) => sid !== undefined && createdIds.has(sid));
        const names = entries.map((e) => (createdIds.has(e.name) ? '<our sid>' : e.name));
        if (onlyOurs) {
          fs.rmSync(dir, { recursive: true, force: true });
          push('removedDirs', { cwd: path.basename(cwd), entries: names });
        } else {
          push('left', { cwd: path.basename(cwd), entries: names, existedBefore });
        }
      }
      report.scratchInTrustedFolders = homeFileNames('trusted_folders.toml', [...scratchCwds.keys()]);
      report.runInActiveSessions = homeFileNames('active_sessions.json', [...createdIds, ...scratchCwds.keys()]);
      // Size and mtime kept, file by file (stat only). active_sessions.json is the owner's grok's too, so it is recorded, not asserted.
      const homeFilesAfter = homeFileStats();
      report.homeFilesUnchanged = Object.fromEntries(HOME_FILES.map((f) => [f, homeFilesBefore[f] === homeFilesAfter[f]]));
      // What changed under memory*/ (never a name past the folder: a file there may name a project). A memtrace file is named
      // `<n>-<pid>.jsonl`: one whose pid is not a grok of this run is another grok's (the owner's own, running meanwhile).
      const memoryAfter = memorySnapshot();
      const ourPids = new Set(procs.map((r) => r.pid));
      const changed = [
        ...[...memoryAfter].filter(([p, v]) => memoryBefore.get(p) !== v).map(([p]) => ({ p, kind: memoryBefore.has(p) ? 'changed' : 'added' })),
        ...[...memoryBefore.keys()].filter((p) => !memoryAfter.has(p)).map((p) => ({ p, kind: 'removed' })),
      ];
      report.memoryChanges = changed.map(({ p, kind }) => {
        const pid = /^\d+-(\d+)\.jsonl$/.exec(path.basename(p))?.[1];
        return { folder: path.relative(GROK_HOME, p).split(path.sep)[0], kind, byThisRun: pid === undefined ? null : ourPids.has(Number(pid)) };
      });
      // The final check: no session folder for any scratch cwd, in either spelling (addScratchCwd), and no grok of this run alive.
      report.foldersLeft = [...scratchCwds.keys()].filter((cwd) => fs.existsSync(path.join(SESSIONS, encodeURIComponent(cwd)))).map((cwd) => path.basename(cwd));
      report.processesAlive = procs.filter((r) => alive(r.pid) || alive(r.pid, true)).map((r) => r.label);
    } catch (e) {
      push('errors', String(e));
    }
    vi.restoreAllMocks();
    if (scratchRoot) fs.rmSync(scratchRoot, { recursive: true, force: true });
    report.violations = violations;
    report.promptsSent = promptsSent;
    report.createdSessions = createdIds.size;
    facts.cleanup = report;
    // Every grok child's GROK_* keys (names only): a session's carry the GROK_CONFIG overlay, a probe's do not (probe.ts builds no extra).
    const childEnvs = procs.map((r) => ({ label: r.label, envGrokKeys: r.envGrokKeys }));
    facts.childEnvs = childEnvs;
    facts.durationMs = Date.now() - t0;
    writeFacts();
    console.log(JSON.stringify(redact(facts), null, 2));
    expect(report.errors).toEqual([]);
    expect(report.left).toEqual([]);
    expect(report.foldersLeft).toEqual([]);
    expect(report.processesAlive).toEqual([]);
    expect((report.memoryChanges as Array<{ byThisRun: boolean | null }> | undefined ?? []).filter((c) => c.byThisRun === true)).toEqual([]);
    expect(report.homeFilesUnchanged).toMatchObject({ 'config.toml': true, 'trusted_folders.toml': true });
    const sessionKeys = [...ALLOWED_GROK_KEYS].sort();
    const probeKeys = sessionKeys.filter((k) => k !== 'GROK_CONFIG');
    expect(childEnvs).toEqual(childEnvs.map(({ label }) => ({ label, envGrokKeys: label.startsWith('probe') ? probeKeys : sessionKeys })));
    expect(violations).toEqual([]);
    expect(promptsSent).toBeLessThanOrEqual(MAX_PROMPTS);
  }, STEP_TIMEOUT_MS);

  it('1. the binary as the app resolves it, and the probe: key sets only, no session/*, the weekly credits before', async () => {
    expect(binInfo, 'resolveGrokBinary').toBeDefined();
    expect(path.isAbsolute(bin), binInfo?.warning ?? 'no grok').toBe(true);
    if (binInfo!.source === 'system') expect(path.basename(bin)).toBe('grok-native');
    expect(binInfo!.version).toMatch(/^\d+\.\d+\.\d+$/);
    // Owner decision: another version warns and runs.
    if (binInfo!.version !== GROK_TESTED_VERSION) {
      console.warn(`grok ${binInfo!.version} is not the verified ${GROK_TESTED_VERSION}: the suite runs anyway`);
      expect(binInfo!.warning).toContain(`tested with Grok ${GROK_TESTED_VERSION}`);
    }
    facts.binary = { source: binInfo!.source, version: binInfo!.version, warning: binInfo!.warning ?? null, isGrokNative: path.basename(bin) === 'grok-native' };

    const { r, rec } = await probe('probe-before');
    before = r;
    facts.probeBefore = probeFacts(r, rec);
    writeFacts();
    expect(r).toMatchObject({ provider: 'grok', ok: true, signedIn: true, status: 'ready' });
    expect(r.cliVersion).toBe(binInfo!.version);
    expect(Object.keys(r.identity ?? {})).toEqual(expect.arrayContaining(['accountUuid', 'email']));
    expect(r.models?.length).toBeGreaterThan(0);
    expect((r.commands ?? []).filter((c) => refusedGrokSlash(`/${c.name}`))).toEqual([]);
    // D29: initialize and the three read-only calls; never a session/*.
    expect(methodsOut(rec!)).toEqual(['initialize', '_x.ai/auth/check_subscription', '_x.ai/auth/info', '_x.ai/billing']);
    expect(rec!.proc!.exited).toBe(true);
    // The weekly credits as the seven_day window (D9), unless the meter is down for a while (TF 10.12).
    if (r.snapshot) {
      expect(r.snapshot.windows).toEqual([expect.objectContaining({ key: 'seven_day', label: 'Weekly credits' })]);
      expect(r.snapshot.windows[0]!.resetsAt).toBeGreaterThan(Date.now());
    } else {
      console.warn(`no credits before the run: ${r.error}`);
    }
    models = r.models!;
    pickModel(models);
    facts.picked = { model, effort: effort ?? null };
    writeFacts();
    // A model that does not say it lacks effort lists its levels (TF 10.13: 1.0.62's `reasoningEfforts` are objects, which an older
    // decoder read as none, so every Grok model lost its effort menu and the overlay named none while this suite stayed green).
    if (models.find((m) => m.value === model)?.supportsEffort !== false) {
      expect(effort, 'the probe listed no effort level for the picked model').toBeDefined();
    }
  }, STEP_TIMEOUT_MS);

  it('2. an ok turn through GrokDriver: our UUIDv7 in the exact cwd, Ask, the overlay\'s model, no lasting write', async () => {
    if (!model) throw new Error('step 1 picked no model');
    A = makeDriver('A');
    const requested = A.d.sessionId;
    await start(A);
    sidA = A.d.sessionId;
    const rec = A.rec!;
    expect(rec, 'the driver\'s grok process').toBeDefined();
    expect(rec.cwd).toBe(cwdMain);
    expect(rec.envGrokKeys).toEqual(expect.arrayContaining(['GROK_CONFIG', 'GROK_DISABLE_AUTOUPDATER', ...GROK_COMPAT_OFF]));
    expect(rec.envGrokKeys).not.toContain('GROK_HOME');
    expect(sidA).toBe(requested);
    expect(sidA).toMatch(UUID_V7_RE);
    expect(sentOf(rec, 'session/new')[0]!.params).toEqual({ cwd: cwdMain, mcpServers: [], _meta: { sessionId: sidA, yoloMode: false, autoMode: false } });
    // The GROK_CONFIG overlay opened the session on the pick (TF 10.12); set_config_option would persist, and the wire refuses it.
    const notices = of(A.events, 'notice').map((n) => n.text);
    facts.openA = {
      methods: methodsOut(rec), model: of(A.events, 'model').at(-1)?.model, effort: of(A.events, 'effort_applied').at(-1)?.effort,
      window: of(A.events, 'context').find((c) => c.window !== undefined)?.window, commands: of(A.events, 'commands').at(-1)?.commands.length,
      notices, envGrokKeys: rec.envGrokKeys, activeSessionsNamesIt: homeFileNames('active_sessions.json', [sidA]),
    };
    writeFacts();
    expect(of(A.events, 'model').at(-1)?.model).toBe(model);
    if (effort) expect(of(A.events, 'effort_applied').at(-1)?.effort).toBe(effort);
    expect(notices.filter((t) => /kept|doesn't offer/.test(t))).toEqual([]);
    expect(methodsOut(rec)).toEqual(['initialize', 'session/new']);
    expect(A.d.inheritedPermissionMode).toBeUndefined();
    for (const c of of(A.events, 'commands').at(-1)?.commands ?? []) expect(refusedGrokSlash(`/${c.name}`)).toBeUndefined();

    const { end, ms } = await turn(A, 'Reply with just the word READY and nothing else. Do not use any tools.');
    expect(end).toMatchObject({ stopReason: 'end_turn', isError: false, answered: true });
    expect(replyOf(A)).toMatch(/READY/i);
    expect(of(A.events, 'cost').at(-1)?.totalUsd).toBeGreaterThan(0);
    // The credits after the turn (D14), unless the meter is down (TF 10.12).
    const usage = await until(() => of(A!.events, 'usage').at(-1), 'the credits after the turn', 20_000).catch(() => undefined);
    const yolo = yoloReports(rec, sidA);
    facts.okTurn = {
      ms, end, kinds: updateKinds(rec), yolo, costUsd: of(A.events, 'cost').at(-1)?.totalUsd,
      usageWindows: usage?.windows.map((w) => w.key) ?? null, methods: methodsOut(rec),
      transcriptPath: A.d.transcriptPath === path.join(sessionDir(cwdMain, sidA), 'updates.jsonl'),
    };
    writeFacts();
    expect(yolo.length).toBeGreaterThan(0);
    expect(yolo.every((y) => y === false)).toBe(true);
    expect(A.d.transcriptPath).toBe(path.join(sessionDir(cwdMain, sidA), 'updates.jsonl'));
    expect(fs.existsSync(A.d.transcriptPath!)).toBe(true);
    if (usage) expect(usage.windows.map((w) => w.key)).toEqual(['seven_day']);
  }, STEP_TIMEOUT_MS);

  it('3. a Write allowed once writes; a second Write rejected ends the turn cancelled / PermissionRejected (D26, D27)', async () => {
    const run = requireMain();
    const rec = run.rec!;
    const asks: PermissionRequest[] = [];
    run.onAsk = (req) => {
      asks.push(req);
      run.d.answer(req.requestId, { kind: 'allow_once' });
    };
    const allowed = await turn(run, writePrompt('a.txt', 'ALPHA'));
    expect(asks).toHaveLength(1);
    const card = asks[0]!;
    expect(card).toMatchObject({ toolName: 'Write', denyEndsTurn: true });
    expect(str(obj(card.input).file_path)).toMatch(/a\.txt$/);
    // D27: the one lasting answer offered is the session-scoped edit grant.
    const suggested = (card.suggestions ?? []).map((x) => str(obj(x).optionId) ?? str(obj(x).type));
    expect(suggested).toEqual(['allow-edits-session']);
    const permissionIds = receivedOf(rec, 'session/request_permission').map((m) => m.id);
    expect(allowed.end).toMatchObject({ stopReason: 'end_turn', isError: false });
    expect(fs.readFileSync(path.join(cwdMain, 'a.txt'), 'utf8').trim()).toBe('ALPHA');
    const writeA = itemsOf(run.tx, 'tool_use').find((i) => JSON.stringify(i.input).includes('a.txt'));
    expect(writeA).toMatchObject({ name: 'Write', status: 'done' });

    run.onAsk = (req) => {
      asks.push(req);
      run.d.answer(req.requestId, { kind: 'reject_once' });
    };
    const rejected = await turn(run, writePrompt('b.txt', 'BETA'));
    run.onAsk = undefined;
    expect(asks).toHaveLength(2);
    expect(rejected.end).toMatchObject({ stopReason: 'cancelled', cancelledBy: 'permission_rejected', isError: false });
    expect(fs.existsSync(path.join(cwdMain, 'b.txt'))).toBe(false);
    const writeB = itemsOf(run.tx, 'tool_use').find((i) => JSON.stringify(i.input).includes('b.txt'));
    expect(writeB).toMatchObject({ name: 'Write', status: 'denied' });
    const answers = rec.out.filter((m) => m.method === undefined && m.result !== undefined).map((m) => obj(obj(m.result).outcome));
    facts.permissions = {
      allowMs: allowed.ms, rejectMs: rejected.ms, agentRequestIds: permissionIds, answers, cardTitle: card.title ? card.title.replace(cwdMain, '<cwd>') : null,
      suggestions: suggested, categories: cancellationCategories(rec), promptComplete: promptCompleteCategories(rec),
      resultCategories: promptResultCategories(rec),
      writeA: writeA?.status, writeB: writeB?.status,
    };
    writeFacts();
    expect(answers).toEqual([{ outcome: 'selected', optionId: 'allow-once' }, { outcome: 'selected', optionId: 'reject-once' }]);
    expect(promptResultCategories(rec).at(-1)).toBe('PermissionRejected');
  }, STEP_TIMEOUT_MS);

  it('4. Stop mid-turn: session/cancel as the reply streams ends the turn cancelled by the user (MidTurnAbort)', async () => {
    const run = requireMain();
    const rec = run.rec!;
    const n = of(run.events, 'turn_ended').length;
    const firstItem = run.events.length;
    run.d.prompt(run.tx, [{ uuid: `live-${++qn}`,
      text: 'Write the numbers from one to four hundred as English words, one per line, with nothing else. Do not use any tools.', human: true }],
    { segmentIndex: 0, now: Date.now() });
    const tPrompt = Date.now();
    await until(() => run.events.slice(firstItem).some((e) => e.type === 'items' && e.changed.some((i) => i.kind === 'assistant_text' || i.kind === 'thinking')),
      'the reply streaming');
    const streamedAfterMs = Date.now() - tPrompt;
    expect(of(run.events, 'turn_ended')).toHaveLength(n);   // still running when it is stopped
    const tCancel = Date.now();
    run.d.interrupt();
    const ended = await until(() => of(run.events, 'turn_ended')[n], 'the cancelled turn', 30_000);
    const cancelMs = Date.now() - tCancel;
    facts.cancel = {
      streamedAfterMs, cancelMs, end: ended.end, categories: cancellationCategories(rec), promptComplete: promptCompleteCategories(rec),
      resultCategories: promptResultCategories(rec), cancelSent: sentOf(rec, 'session/cancel').length,
      replyChars: itemsOf(run.tx, 'assistant_text').at(-1)?.text.length ?? 0,
    };
    writeFacts();
    expect(sentOf(rec, 'session/cancel')).toEqual([{ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: sidA } }]);
    expect(ended.end).toMatchObject({ stopReason: 'cancelled', cancelledBy: 'user', isError: false });
    expect(promptResultCategories(rec).at(-1)).toBe('MidTurnAbort');
  }, STEP_TIMEOUT_MS);

  it('5. stop, then a new GrokDriver resumes the same id with the exact cwd string and goes on with the conversation', async () => {
    const run = requireMain();
    const recA = run.rec!;
    const tStop = Date.now();
    await run.d.stop({ cancelWaitMs: 2_000, graceMs: 4_000 });
    const stopMs = Date.now() - tStop;
    expect(run.exits).toEqual([expect.objectContaining({ exitedCleanly: true })]);
    expect(methodsOut(recA).slice(-1)).toEqual(['session/close']);
    expect(fs.existsSync(path.join(sessionDir(cwdMain, sidA), 'summary.json'))).toBe(true);
    const activeAfterStop = homeFileNames('active_sessions.json', [sidA]);

    const B = makeDriver('B', { mode: 'resume', sessionId: sidA, grokCwd: cwdMain });
    await start(B);
    const rec = B.rec!;
    expect(methodsOut(rec)).toEqual(['initialize', 'session/resume']);
    expect(sentOf(rec, 'session/resume')[0]!.params).toEqual({ sessionId: sidA, cwd: cwdMain, mcpServers: [], _meta: { yoloMode: false, autoMode: false } });
    expect(B.tx.items).toEqual([]);   // resume does not replay; the history is updates.jsonl's (§5.8)
    const resumedModel = of(B.events, 'model').at(-1)?.model;
    const { end, ms } = await turn(B, 'Earlier in this conversation you created a file named a.txt. What exact word did it contain? '
      + 'Reply with just that word. Do not use any tools.');
    facts.resume = {
      stopMs, exitA: run.exits[0], activeAfterStop, methods: methodsOut(rec), resumedModel, resumedEffort: of(B.events, 'effort_applied').at(-1)?.effort,
      background: of(B.events, 'background').map((b) => b.running), kinds: updateKinds(rec), ms, end, remembered: /ALPHA/i.test(replyOf(B)),
      costUsd: of(B.events, 'cost').at(-1)?.totalUsd ?? null,
    };
    writeFacts();
    // The session's stored model and effort are the overlay's own, so nothing was set (and set_config_option is refused on the wire).
    expect(resumedModel).toBe(model);
    if (effort) expect(of(B.events, 'effort_applied').at(-1)?.effort).toBe(effort);
    expect(end).toMatchObject({ stopReason: 'end_turn', isError: false });
    expect(replyOf(B)).toMatch(/ALPHA/i);
    await B.d.stop({ cancelWaitMs: 2_000, graceMs: 4_000 });
    expect(B.exits).toEqual([expect.objectContaining({ exitedCleanly: true })]);
  }, STEP_TIMEOUT_MS);

  it('6. the /private/tmp spelling of the same cwd is refused by MuxCode before anything runs: never sent to grok (TF 10.4)', async () => {
    requireMain();
    const realCwd = fs.realpathSync(cwdMain);
    expect(realCwd).not.toBe(cwdMain);
    expect(realCwd.startsWith('/private/')).toBe(true);
    // Grok keyed the session by the string session/new got (TF 10.4): one folder, the `/tmp/…` one.
    expect(fs.existsSync(sessionDir(cwdMain, sidA))).toBe(true);
    expect(fs.existsSync(path.join(SESSIONS, encodeURIComponent(realCwd)))).toBe(false);
    const n = procs.length;
    const C = makeDriver('C', { mode: 'resume', sessionId: sidA, grokCwd: realCwd });
    const err = await C.d.start().catch((e: unknown) => e);
    facts.otherSpelling = { kind: (err as GrokStartError).kind, message: (err as Error).message.split(realCwd).join('<real cwd>').split(cwdMain).join('<cwd>') };
    writeFacts();
    expect(err).toBeInstanceOf(GrokStartError);
    expect((err as GrokStartError).kind).toBe('path_moved');
    expect((err as Error).message).toBe(
      `This Grok session was started in ${cwdMain}, and Grok resumes a session only from the exact path it started in (not ${realCwd}). ${GROK_FRESH_SESSION_WAY_ON}`);
    expect(procs.length).toBe(n);   // nothing spawned
    expect(procs.flatMap((r) => r.out).filter((m) => obj(m.params).cwd === realCwd)).toEqual([]);
    expect(C.d.exited).toBe(true);
  }, STEP_TIMEOUT_MS);

  it('7. one full SessionManager round trip in Bypass: no card, the file written, sessions/changed reports yolo, a Grok segment', async () => {
    if (!model) throw new Error('step 1 picked no model');
    H = await makeHarness({ managerHome: HOME_DIR });
    const account: Account = {
      id: 'acc-grok-live', alias: 'grok', color: '#4E9F72', configDir: null, origins: [{ kind: 'default' }], appOwned: false,
      identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready', provider: 'grok', tierWeight: 1, addedAt: 0, monogram: 'GR',
      flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, models,
    };
    H.accounts.push(account);
    H.grokBinary = binInfo;
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: account.id, permissionMode: 'bypassPermissions', model, ...(effort ? { effort } : {}) });
    addScratchCwd(conv.cwd);
    sessionCwds.add(conv.cwd);
    const n = procs.length;
    nextLabel = 'SM';
    const t = Date.now();
    await H.sm.send(conv.id, writePrompt('c.txt', 'GAMMA'));
    const settled = (s: LiveSessionState) => s.phase === 'idle' || s.phase === 'limited' || s.phase === 'error';
    const s = await H.waitFor(() => {
      const st = H!.state(conv.id);
      return H!.items(conv.id).some((i) => i.kind === 'turn_result') && st && settled(st) ? st : undefined;
    }, 'the Bypass turn', PROMPT_TIMEOUT_MS);
    const ms = Date.now() - t;
    const rec = procs.slice(n).find((r) => r.label === 'SM')!;
    const seg = H.store.getConversation(conv.id)!.segments[0]!;
    const sid = seg.claudeSessionId;
    const cards = H.events.filter((e) => e.type === 'session.state' && e.state.conversationId === conv.id)
      .reduce((max, e) => Math.max(max, e.type === 'session.state' ? e.state.pendingPermissions.length : 0), 0);
    const write = H.items(conv.id).find((i): i is Extract<ChatItem, { kind: 'tool_use' }> => i.kind === 'tool_use' && JSON.stringify(i.input).includes('c.txt'));
    const credits = await H.waitFor(() => H!.usage.getAll().find((u) => u.accountId === account.id)?.snapshot?.windows.length,
      'the credits after the turn', 20_000).then(() => H!.usage.getAll().find((u) => u.accountId === account.id)!.snapshot!.windows, () => undefined);
    const yolo = rec ? yoloReports(rec, sid) : [];
    facts.sessionManager = {
      ms, phase: s.phase, lastError: s.lastError ?? null, permissionMode: s.permissionMode, model: s.model, maxCards: cards,
      newMeta: rec ? obj(sentOf(rec, 'session/new')[0]?.params)._meta : null, permissionRequests: rec ? receivedOf(rec, 'session/request_permission').length : null,
      yolo, write: write ? { name: write.name, status: write.status } : null, kinds: rec ? updateKinds(rec) : null,
      segment: { provider: seg.provider, configDir: seg.configDir, grokCwdIsConvCwd: seg.grokCwd === conv.cwd, v7: UUID_V7_RE.test(sid),
        transcriptPath: seg.transcriptPath === path.join(sessionDir(conv.cwd, sid), 'updates.jsonl') },
      credits: credits?.map((w) => ({ key: w.key, label: w.label })) ?? null,
      costUsd: H.items(conv.id).filter((i): i is Extract<ChatItem, { kind: 'turn_result' }> => i.kind === 'turn_result').at(-1)?.costUsd ?? null,
    };
    writeFacts();
    expect(rec, 'SessionManager\'s grok process').toBeDefined();
    expect(s.phase).toBe('idle');
    expect(s.permissionMode).toBe('bypassPermissions');
    expect(s.model).toBe(model);
    expect(cards).toBe(0);
    expect(receivedOf(rec, 'session/request_permission')).toEqual([]);
    expect(sentOf(rec, 'session/new')[0]!.params).toEqual({ cwd: conv.cwd, mcpServers: [], _meta: { sessionId: sid, yoloMode: true, autoMode: false } });
    expect(yolo.length).toBeGreaterThan(0);
    expect(yolo.every((y) => y === true)).toBe(true);
    expect(fs.readFileSync(path.join(conv.cwd, 'c.txt'), 'utf8').trim()).toBe('GAMMA');
    expect(write).toMatchObject({ name: 'Write', status: 'done' });
    expect(seg).toMatchObject({ provider: 'grok', accountId: account.id, configDir: null, grokCwd: conv.cwd });
    expect(sid).toMatch(UUID_V7_RE);
    expect(seg.transcriptPath).toBe(path.join(sessionDir(conv.cwd, sid), 'updates.jsonl'));
    if (credits) expect(credits).toEqual([expect.objectContaining({ key: 'seven_day', label: 'Weekly credits' })]);

    await H.sm.stop(conv.id);
    await until(() => rec.proc?.exited, 'SessionManager\'s grok to exit', 15_000);
    await H.cleanup();
    H = undefined;
  }, STEP_TIMEOUT_MS);

  it('7b. two Grok sessions on one home at once: turns on C, D, then C again; neither loses its sign-in (D14, TF 10.3, 10.11)', async () => {
    if (!model) throw new Error('step 1 picked no model');
    // Every grok start rewrites the home's auth.json (TF 10.3); whether two engines in one home both refresh it safely was unverified.
    const cwdSecond = path.join(scratchRoot, 'second');
    fs.mkdirSync(cwdSecond, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: cwdSecond });
    addScratchCwd(cwdSecond);
    sessionCwds.add(cwdSecond);
    const C = makeDriver('C');
    const D = makeDriver('D', { grokCwd: cwdSecond });
    await start(C);
    await start(D);
    expect(C.d.pid).not.toBe(D.d.pid);
    const prompt = 'Reply with just the word READY and nothing else. Do not use any tools.';
    const c1 = await turn(C, prompt);
    const d1 = await turn(D, prompt);
    const c2 = await turn(C, prompt);
    const authStill = fs.existsSync(path.join(GROK_HOME, 'auth.json'));   // a stat, never a read (§0 rule 1)
    facts.twoSessions = {
      ends: [c1.end, d1.end, c2.end].map((e) => ({ stopReason: e.stopReason, isError: e.isError, answered: e.answered })),
      ms: [c1.ms, d1.ms, c2.ms], authFailed: [...of(C.events, 'auth_failed'), ...of(D.events, 'auth_failed')].length, authStill,
      exits: [C.exits.length, D.exits.length],
    };
    writeFacts();
    for (const e of [c1.end, d1.end, c2.end]) expect(e).toMatchObject({ stopReason: 'end_turn', isError: false, answered: true });
    expect([...of(C.events, 'auth_failed'), ...of(D.events, 'auth_failed')]).toEqual([]);
    expect(authStill).toBe(true);
    await C.d.stop({ cancelWaitMs: 2_000, graceMs: 4_000 });
    await D.d.stop({ cancelWaitMs: 2_000, graceMs: 4_000 });
    expect([...C.exits, ...D.exits]).toEqual([expect.objectContaining({ exitedCleanly: true }), expect.objectContaining({ exitedCleanly: true })]);
  }, STEP_TIMEOUT_MS);

  it('8. the weekly credits after the run (a probe, no session/*), beside the ones before', async () => {
    const { r, rec } = await probe('probe-after');
    facts.probeAfter = probeFacts(r, rec);
    const b = before?.snapshot?.windows[0];
    const a = r.snapshot?.windows[0];
    facts.credits = {
      before: b ? { usedPct: typeof b.usedPct } : null, after: a ? { usedPct: typeof a.usedPct } : null,
      samePeriod: b && a ? b.resetsAt === a.resetsAt : null,
      nonDecreasing: b && a && typeof b.usedPct === 'number' && typeof a.usedPct === 'number' ? a.usedPct >= b.usedPct : null,
      costOfMainSessionUsd: A ? of(A.events, 'cost').at(-1)?.totalUsd ?? null : null,
    };
    writeFacts();
    expect(r).toMatchObject({ ok: true, signedIn: true, status: 'ready' });
    expect(methodsOut(rec!)).toEqual(['initialize', '_x.ai/auth/check_subscription', '_x.ai/auth/info', '_x.ai/billing']);
    if (b && a && b.resetsAt === a.resetsAt && typeof b.usedPct === 'number' && typeof a.usedPct === 'number') {
      expect(a.usedPct).toBeGreaterThanOrEqual(b.usedPct);
    }
  }, STEP_TIMEOUT_MS);
});
