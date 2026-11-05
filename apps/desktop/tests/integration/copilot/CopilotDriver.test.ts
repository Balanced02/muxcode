// CopilotDriver against fake-copilot. The fake is the contract this build implements (GitHub's ACP docs plus the decisions
// in this repo), not a capture of a signed-in copilot. Temp homes only. The wire log is what MuxCode wrote on stdin.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranscriptState } from '@shared/transcript/reducer';
import type { AgentEvent, AgentExit } from '../../../src/main/agent/types';
import {
  COPILOT_RESUME_UNAVAILABLE, COPILOT_SIGNED_OUT_TEXT, CopilotDriver, CopilotStartError, type CopilotDriverOptions,
} from '../../../src/main/copilot/CopilotDriver';
import { HomeMutex } from '../../../src/main/grok/homeMutex';
import { copilotLegacySessionDir, copilotUpdatesPath, isCopilotTranscriptPath } from '../../../src/main/copilot/paths';
import { FAKE_GROK_BIN, makeTempHome, type TempHome } from '../../fixtures/home.mjs';

const FAKE_COPILOT_BIN = path.join(path.dirname(FAKE_GROK_BIN), 'fake-copilot.mjs');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let h: TempHome;
let cwd: string;
let log: string;
let wire: string;
const drivers: CopilotDriver[] = [];

beforeEach(() => {
  h = makeTempHome({ prefix: 'mcd-' });
  cwd = h.path('Projects/harbor');
  mkdirSync(cwd, { recursive: true });
  log = h.path('copilot.log');
  wire = h.path('wire.log');
});
afterEach(async () => {
  for (const d of drivers.splice(0)) await d.stop({ cancelWaitMs: 0, graceMs: 0 }).catch(() => undefined);
  h.cleanup();
});

type Ev<T extends AgentEvent['type']> = Extract<AgentEvent, { type: T }>;
const of = <T extends AgentEvent['type']>(events: AgentEvent[], type: T): Ev<T>[] => events.filter((e): e is Ev<T> => e.type === type);

async function until<T>(fn: () => T | undefined | false, timeout = 8_000): Promise<T> {
  return vi.waitFor(() => {
    const v = fn();
    if (!v) throw new Error('not yet');
    return v;
  }, { timeout, interval: 10 });
}

interface Run { d: CopilotDriver; events: AgentEvent[]; exits: AgentExit[]; tx: ReturnType<typeof createTranscriptState> }

function make(o: Partial<CopilotDriverOptions> & { extra?: Record<string, string> } = {}): Run {
  const { extra, ...rest } = o;
  const events: AgentEvent[] = [];
  const exits: AgentExit[] = [];
  const tx = createTranscriptState();
  const d = new CopilotDriver({
    binary: FAKE_COPILOT_BIN, configDir: null, home: h.home,
    baseEnv: {
      HOME: h.home, USER: 'alex', PATH: `/usr/bin:/bin:${path.dirname(process.execPath)}`,
      FAKE_COPILOT_LOG: log, FAKE_COPILOT_WIRE_LOG: wire, FAKE_COPILOT_RECORD_ENV: '1',
      GH_TOKEN: 'bait-not-a-token', GITHUB_TOKEN: 'bait-not-a-token', CLAUDE_CONFIG_DIR: '/tmp/claude',
      GROK_HOME: '/tmp/grok', COPILOT_HOME: '/tmp/bait', COPILOT_GITHUB_TOKEN: 'bait-not-a-token', ...extra,
    },
    accountId: 'c1', mode: 'new', copilotCwd: cwd, sessionsRoot: h.path('userData/copilot-sessions'), permissionMode: 'default', allowBypass: false,
    transcript: () => tx, segmentIndex: () => 0, onEvent: (e) => events.push(e), onExit: (e) => exits.push(e),
    mutex: new HomeMutex(), ...rest,
  });
  drivers.push(d);
  return { d, events, exits, tx };
}

async function started(o: Parameters<typeof make>[0] = {}): Promise<Run> {
  const r = make(o);
  await r.d.start();
  return r;
}

const readJsonl = (file: string) => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const starts = () => readJsonl(log);
const sent = () => readJsonl(wire);
const methods = () => sent().map((m) => m.method ?? `answer:${m.id}`);

let qn = 0;
async function turn(r: Run, text: string): Promise<Ev<'turn_ended'>> {
  const n = of(r.events, 'turn_ended').length;
  r.d.prompt(r.tx, [{ uuid: `q-${++qn}`, text, human: true }], { segmentIndex: 0, now: Date.now() });
  return until(() => of(r.events, 'turn_ended')[n]);
}

describe('start', () => {
  it('a new session: --acp --stdio, no GitHub token, no home override, initialize and session/new with no _meta', async () => {
    const r = await started({ extra: { FAKE_COPILOT_SESSION_ID: 'srv-1', FAKE_COPILOT_MODELS: JSON.stringify([{ modelId: 'gpt-5', name: 'GPT-5' }]) } });
    expect(starts()[0]).toMatchObject({
      argv: ['--acp', '--stdio'], cwd,
      env: { hasGhToken: false, hasGithubToken: false, copilotHome: null, claudeConfigDir: null, grokHome: null, copilotPrefixed: [] },
    });
    expect(methods()).toEqual(['initialize', 'session/new']);
    expect(sent()[0].params).toEqual({ protocolVersion: 1, clientCapabilities: {} });
    expect(sent()[1].params).toEqual({ cwd, mcpServers: [] });
    expect(sent()[1].params._meta).toBeUndefined();
    expect(r.d.sessionId).toBe('srv-1');
    expect(r.d.launched).toEqual({ yolo: false, auto: false });
    expect(r.d.launchedModel).toBeNull();
    expect(r.d.launchedEffort).toBeNull();
    expect(r.d.models()).toEqual([{ value: 'gpt-5', displayName: 'GPT-5' }]);
    const sid = of(r.events, 'session_id')[0]!;
    expect(sid.transcriptPath).toBe(copilotUpdatesPath(h.path('userData/copilot-sessions'), path.join(h.home, '.copilot'), cwd, 'srv-1'));
    expect(isCopilotTranscriptPath(sid.transcriptPath)).toBe(true);
    expect(existsSync(path.join(h.home, '.copilot', 'config.json'))).toBe(false);
    // MuxCode wrote nothing into the Copilot home it did not create.
    expect(existsSync(path.join(h.home, '.copilot'))).toBe(false);
    const names = of(r.events, 'commands').flatMap((e) => e.commands.map((c) => c.name));
    expect(names).toContain('compact');
    expect(names).not.toContain('login');
    expect(names).not.toContain('allow-all');
  });

  it('model, effort and Bypass are launch flags', async () => {
    await started({ model: 'gpt-5', effort: 'max', permissionMode: 'bypassPermissions', allowBypass: true });
    expect(starts()[0]!.argv).toEqual(['--acp', '--stdio', '--model', 'gpt-5', '--effort', 'max', '--allow-all']);
  });

  it('a signed-out home is signed_out and emits auth_failed; a protocol other than 1 sends nothing after initialize', async () => {
    const signed = make({ extra: { FAKE_COPILOT_AUTH: 'required' } });
    await expect(signed.d.start()).rejects.toMatchObject({ name: 'CopilotStartError', kind: 'signed_out' });
    expect(of(signed.events, 'auth_failed')[0]!.text).toContain(COPILOT_SIGNED_OUT_TEXT);
    expect(methods()).toEqual(['initialize', 'session/new']);

    const protocol = make({ extra: { FAKE_COPILOT_PROTOCOL_VERSION: '2' } });
    await expect(protocol.d.start()).rejects.toMatchObject({ kind: 'protocol' });
    expect(methods().filter((m) => m === 'initialize')).toHaveLength(2);
    expect(methods().filter((m) => m === 'session/prompt')).toEqual([]);
  });

  it('a message that names a sign-in is the same signed_out', async () => {
    const r = make({ extra: { FAKE_COPILOT_AUTH: 'message' } });
    await expect(r.d.start()).rejects.toBeInstanceOf(CopilotStartError);
    expect(of(r.events, 'auth_failed')[0]!.text).toMatch(/login/);
  });

  it('a missing folder spawns nothing', async () => {
    const r = make({ copilotCwd: h.path('gone') });
    await expect(r.d.start()).rejects.toMatchObject({ kind: 'path_moved' });
    expect(starts()).toEqual([]);
  });
});

describe('turns', () => {
  it('sends the text, echoes it, and appends a user chunk plus the reply', async () => {
    const r = await started({ extra: { FAKE_COPILOT_SESSION_ID: 'srv-1' } });
    const ended = await turn(r, 'hello copilot');
    expect(ended.end).toMatchObject({ stopReason: 'end_turn', promptIds: ['q-1'] });
    const prompt = sent().find((m) => m.method === 'session/prompt')!.params.prompt;
    expect(prompt).toEqual([{ type: 'text', text: 'hello copilot' }]);
    const file = r.d.transcriptPath!;
    // The log is appended in the background, so it can trail the turn's end.
    const lines = await until(() => { const t = readFileSync(file, 'utf8'); return t.includes('echo: hello copilot') && t; });
    expect(lines).toContain('hello copilot');
    expect(r.tx.items.some((i) => i.kind === 'user' && i.text === 'hello copilot')).toBe(true);
    expect(r.tx.items.some((i) => i.kind === 'assistant_text' && i.text === 'echo: hello copilot')).toBe(true);
  });

  it('an image mention is an image block; the bytes are not written into the transcript', async () => {
    writeFileSync(path.join(cwd, 'shot.png'), PNG);
    const r = await started();
    await turn(r, 'see @shot.png');
    const prompt = sent().find((m) => m.method === 'session/prompt')!.params.prompt;
    expect(prompt[0]).toEqual({ type: 'text', text: 'see @shot.png' });
    expect(prompt[1]).toMatchObject({ type: 'image', mimeType: 'image/png', data: PNG.toString('base64') });
    expect(readFileSync(r.d.transcriptPath!, 'utf8')).not.toContain(PNG.toString('base64'));
    expect(r.tx.items.some((i) => i.kind === 'assistant_text' && i.text.includes('and an image'))).toBe(true);
  });

  it('a missing image throws before the prompt, and a refused slash command is never sent', async () => {
    const r = await started();
    expect(() => r.d.prompt(r.tx, [{ uuid: 'q', text: 'see @missing.png', human: true }], { segmentIndex: 0, now: 1 }))
      .toThrow(/Couldn't attach missing.png/);
    expect(() => r.d.prompt(r.tx, [{ uuid: 'q2', text: '/login', human: true }], { segmentIndex: 0, now: 1 }))
      .toThrow(/doesn't run \/login on Copilot sessions/);
    expect(sent().some((m) => m.method === 'session/prompt')).toBe(false);
  });

  it('setModel and setEffort throw: they are launch flags', async () => {
    const r = await started();
    await expect(r.d.setModel('gpt-5')).rejects.toThrow(/launch flag/);
    await expect(r.d.setEffort('low')).rejects.toThrow(/launch flag/);
  });

  it('interrupt cancels a prompt the CLI is still holding', async () => {
    const r = await started({ extra: { FAKE_COPILOT_HOLD: '1' } });
    const n = of(r.events, 'turn_ended').length;
    r.d.prompt(r.tx, [{ uuid: 'q', text: 'wait', human: true }], { segmentIndex: 0, now: 1 });
    await until(() => sent().some((m) => m.method === 'session/prompt'));
    r.d.interrupt();
    const ended = await until(() => of(r.events, 'turn_ended')[n]);
    expect(ended.end.stopReason).toBe('cancelled');
    expect(ended.end.cancelledBy).toBe('user');
  });
});

describe('permissions', () => {
  it('offers allow once and the session option, and refuses a lasting allow-always', async () => {
    const r = await started({ extra: { FAKE_COPILOT_PERMISSION: '1' } });
    r.d.prompt(r.tx, [{ uuid: 'q', text: 'read it', human: true }], { segmentIndex: 0, now: 1 });
    const ask = await until(() => of(r.events, 'ask')[0]);
    expect(ask.request).toMatchObject({
      toolName: 'Read file', title: 'Read file',
      suggestions: [{ type: 'acpOption', optionId: 'allow-session', name: 'Allow for session', destination: 'session' }],
    });
    expect(ask.request.denyEndsTurn).toBeUndefined();
    expect(() => r.d.answer(ask.request.requestId, { optionId: 'allow-always' })).toThrow(/allow-always/);
    r.d.answer(ask.request.requestId, { kind: 'allow_once' });
    const ended = await until(() => of(r.events, 'turn_ended')[0]);
    expect(ended.end.stopReason).toBe('end_turn');
  });
});

describe('resume', () => {
  it('session/resume keeps the requested id, and both methods missing is never a new session', async () => {
    const ok = await started({ mode: 'resume', sessionId: 'kept-id', extra: { FAKE_COPILOT_SESSION_ID: 'other-id' } });
    expect(ok.d.sessionId).toBe('kept-id');
    expect(methods()).toEqual(['initialize', 'session/resume']);
    expect(sent()[1].params.sessionId).toBe('kept-id');

    const missing = make({ mode: 'resume', sessionId: 'kept-id', extra: { FAKE_COPILOT_RESUME: 'missing' } });
    await expect(missing.d.start()).rejects.toThrow(COPILOT_RESUME_UNAVAILABLE);
    expect(methods().filter((m) => m === 'session/new')).toEqual([]);
    expect(methods().filter((m) => m === 'session/resume')).toEqual(['session/resume', 'session/resume']);
    expect(methods().filter((m) => m === 'session/load')).toEqual(['session/load']);
  });

  it("session/load's history replay is not live output: no items, nothing appended to updates.jsonl", async () => {
    const r = await started({ mode: 'resume', sessionId: 'kept-id', extra: { FAKE_COPILOT_RESUME: 'load-only' } });
    expect(methods()).toEqual(['initialize', 'session/resume', 'session/load']);
    expect(of(r.events, 'items')).toEqual([]);
    expect(r.tx.items).toEqual([]);
    expect(readJsonl(copilotUpdatesPath(h.path('userData/copilot-sessions'), path.join(h.home, '.copilot'), cwd, 'kept-id'))).toEqual([]);
  });

  it("a resume copies the first build's transcript out of the Copilot home once, and leaves the old copy as it is", async () => {
    const legacyDir = copilotLegacySessionDir(path.join(h.home, '.copilot'), cwd, 'kept-id');
    mkdirSync(legacyDir, { recursive: true });
    const line = `${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'kept-id', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before' } } } })}\n`;
    writeFileSync(path.join(legacyDir, 'updates.jsonl'), line);
    writeFileSync(path.join(legacyDir, 'summary.json'), '{"generated_title":"Footer"}');
    const r = await started({ mode: 'resume', sessionId: 'kept-id' });
    const now = copilotUpdatesPath(h.path('userData/copilot-sessions'), path.join(h.home, '.copilot'), cwd, 'kept-id');
    expect(r.d.transcriptPath).toBe(now);
    expect(readFileSync(now, 'utf8')).toBe(line);
    expect(readFileSync(path.join(path.dirname(now), 'summary.json'), 'utf8')).toBe('{"generated_title":"Footer"}');
    expect(readFileSync(path.join(legacyDir, 'updates.jsonl'), 'utf8')).toBe(line);
    await r.d.stop({ cancelWaitMs: 0, graceMs: 0 });

    // The new folder is the record from then on: a second resume copies nothing over it.
    writeFileSync(path.join(legacyDir, 'updates.jsonl'), 'stale\n');
    await started({ mode: 'resume', sessionId: 'kept-id' });
    expect(readFileSync(now, 'utf8')).toBe(line);
  });

  it('a resume with no id fails before anything is spawned', async () => {
    const r = make({ mode: 'resume', sessionId: '' });
    await expect(r.d.start()).rejects.toThrow(COPILOT_RESUME_UNAVAILABLE);
    expect(starts()).toEqual([]);
  });
});
