// TerminalManager with a child_process-backed PtySpawn (never node-pty), the fake CLI and a temp HOME (ARCHITECTURE §5.9, §0 rule 8).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Account, AccountUsageState, AppSettings, Conversation, LimitBlock } from '@shared/models';
import type { MuxEvent } from '@shared/ipc';
import { GROK_NO_TERMINAL } from '@shared/providers';
import { ConversationStore } from '../../../../src/main/sessions/ConversationStore';
import { LiveLock } from '../../../../src/main/sessions/liveLock';
import type { SessionManager } from '../../../../src/main/sessions/SessionManager';
import {
  INITIAL_INPUT_QUIET_MS, INITIAL_INPUT_WAIT_MS, TERMINAL_TOMBSTONE_MS, TerminalManager, buildTerminalEnv, crossesOrgBoundary, endReasonForBlock, type PtySpawn,
  type TerminalManagerOptions,
} from '../../../../src/main/terminal/TerminalManager';
import { GROK_COMPAT_OFF } from '../../../../src/main/env/childEnv';
import {
  FAKE_CLAUDE_BIN, addProfile, fakeClaudeEnv, makeTempHome, projectSlug, readInvocationLog, readJsonl, setScenario, setUsage,
  writeDefaultProfile, writeTranscript, type TempHome,
} from '../../../fixtures/home.mjs';
import { withGroupKill } from '../../../../src/main/terminal/ptyFactory';
import { childPtyFactory, sleep, waitFor, type ChildPtyFactory } from './childPty';

const SETTINGS_ARG = ['--settings', '{"autoContinueAtUsageLimit":false}'];
const MODEL = 'claude-sonnet-4-5';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let h: TempHome;
let home: string;
let workDir: string;
let harbor: string;       // realpath of the Harbor workspace
let logFile: string;
let managers: TerminalManager[];
let factories: ChildPtyFactory[];
let stores: ConversationStore[];

function account(o: Partial<Account> & Pick<Account, 'id' | 'alias' | 'configDir'>): Account {
  return {
    color: '#8B5CF6', origins: [{ kind: 'default' }], appOwned: false, identity: {}, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    tierWeight: 1, addedAt: 1, monogram: 'C', ...o,
  };
}

function accounts(): Account[] {
  return [
    account({ id: 'acc-claude', alias: 'claude', configDir: null, identity: { email: 'alex@example.com', organizationUuid: 'org-personal' } }),
    account({ id: 'acc-work', alias: 'claude-work', configDir: workDir, kind: 'organization',
      identity: { email: 'work@example.com', organizationName: 'Acme Ltd', organizationUuid: 'org-acme' } }),
    account({ id: 'acc-client', alias: 'claude-client', configDir: path.join(home, '.claude-client'), status: 'needs_signin' }),
    account({ id: 'acc-ops', alias: 'claude-ops', configDir: path.join(home, '.claude-ops'), identity: { organizationUuid: 'org-personal' } }),
  ];
}

/** Base env with leak bait: none of these may reach a terminal. */
function baseEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    ...fakeClaudeEnv(home),
    SHELL: '/bin/sh',
    FAKE_CLAUDE_LOG: logFile,
    ANTHROPIC_API_KEY: 'bait', CLAUDECODE: '1', CLAUDE_CODE_RETRY_WATCHDOG: '1', CLAUDE_CONFIG_DIR: '/Users/alex/.claude-leak',
    CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_AGENT_SDK_CLIENT_APP: 'other/1', AI_AGENT: 'x', NODE_OPTIONS: '--no-warnings',
    TERM: 'dumb', TERM_PROGRAM: 'iTerm.app', ELECTRON_RUN_AS_NODE: '1', PWD: '/', COLUMNS: '10',
    ...extra,
  };
}
// CLAUDE_CODE_STARTUP_FAILURE_RESULTS is not inherited (the bait has none): buildChildEnv sets it for the CLI, and a terminal drops it.
const BAIT_KEYS = ['ANTHROPIC_API_KEY', 'CLAUDECODE', 'CLAUDE_CODE_RETRY_WATCHDOG', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP',
  'CLAUDE_CODE_STARTUP_FAILURE_RESULTS', 'AI_AGENT', 'NODE_OPTIONS', 'TERM_PROGRAM', 'ELECTRON_RUN_AS_NODE', 'PWD', 'COLUMNS'];

interface Harness {
  tm: TerminalManager;
  store: ConversationStore;
  factory: ChildPtyFactory;
  lock: LiveLock;
  release: ReturnType<typeof vi.fn>;
  /** SessionManager.refreshHistory calls (a claude terminal's exit). */
  refresh: ReturnType<typeof vi.fn>;
  order: string[];
  events: MuxEvent[];
  conv: Conversation;
  blocks: { block: LimitBlock; o: { terminalId: string; conversationId: string } }[];
}

async function setup(o: { accountId?: string; tm?: Partial<TerminalManagerOptions>; env?: Record<string, string | undefined> } = {}): Promise<Harness> {
  const order: string[] = [];
  const factory = childPtyFactory(() => order.push('spawn'));
  factories.push(factory);
  const store = new ConversationStore({ dir: path.join(home, 'userData', String(stores.length)), debounceMs: 5 });
  stores.push(store);
  await store.load();
  const project = await store.addProject(harbor);
  const conv = store.createConversation({
    projectId: project.id, permissionMode: 'default', origin: 'app', initialAccountId: o.accountId ?? 'acc-claude', model: MODEL,
  });
  const release = vi.fn(async (conversationId: string) => {
    order.push('release');
    void conversationId;
  });
  const refresh = vi.fn(async (conversationId: string) => {
    void conversationId;
  });
  const lock = new LiveLock();
  let n = 0;
  const events: MuxEvent[] = [];
  const blocks: Harness['blocks'] = [];
  const tm = new TerminalManager({
    sessions: { releaseForTerminal: release, refreshHistory: refresh } as unknown as SessionManager,
    store,
    accounts,
    binary: () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    baseEnv: () => baseEnv(o.env),
    spawn: factory.spawn,
    lock,
    index: { findLiveHolders: async () => [] },
    onBlock: (block, info) => blocks.push({ block, o: info }),
    newId: () => id(++n),
    pollMs: 40,
    killGraceMs: 2000,
    ...o.tm,
  });
  tm.on('event', (e: MuxEvent) => events.push(e));
  managers.push(tm);
  return { tm, store, factory, lock, release, refresh, order, events, conv, blocks };
}

const dataOf = (x: Harness, terminalId: string) =>
  x.events.filter((e): e is Extract<MuxEvent, { type: 'terminal.data' }> => e.type === 'terminal.data' && e.terminalId === terminalId).map((e) => e.data).join('');
const exitsOf = (x: Harness, terminalId: string) =>
  x.events.filter((e): e is Extract<MuxEvent, { type: 'terminal.exit' }> => e.type === 'terminal.exit' && e.terminalId === terminalId);
/** The offset every terminal.data of a terminal carried, and the running length of its output, which they must equal. */
const offsetsOf = (x: Harness, terminalId: string) =>
  x.events.filter((e): e is Extract<MuxEvent, { type: 'terminal.data' }> => e.type === 'terminal.data' && e.terminalId === terminalId).map((e) => e.offset);
const runningLengths = (x: Harness, terminalId: string) => {
  let n = 0;
  return x.events.filter((e): e is Extract<MuxEvent, { type: 'terminal.data' }> => e.type === 'terminal.data' && e.terminalId === terminalId).map((e) => (n += e.data.length));
};
const limitsOf = (x: Harness) => x.events.filter((e): e is Extract<MuxEvent, { type: 'terminal.limit' }> => e.type === 'terminal.limit');

function limitRecord(o: { uuid: string; resetsAt: number; rateLimitType?: string; sessionId?: string }) {
  return {
    parentUuid: null, isSidechain: false, userType: 'external', cwd: harbor, sessionId: o.sessionId ?? 'sid', version: '2.1.273', type: 'assistant',
    message: { model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', usage: { input_tokens: 0, output_tokens: 0 },
      content: [{ type: 'text', text: "You've hit your session limit · resets 3pm (UTC)" }] },
    error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429,
    quotaLimits: { status: 'rejected', resetsAt: o.resetsAt, rateLimitType: o.rateLimitType ?? 'five_hour', overageStatus: 'rejected', isUsingOverage: false },
    uuid: o.uuid, timestamp: new Date().toISOString(),
  };
}

function isGone(x: Harness, index: number): boolean {
  const child = x.factory.calls[index].pty.child;
  return child.exitCode !== null || child.signalCode !== null;
}

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-terminal-' });
  home = h.home;
  vi.stubEnv('MUXCODE_HOME', home);
  writeDefaultProfile(home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
  workDir = addProfile(home, 'work', { account: { email: 'work@example.com', orgName: 'Acme Ltd', orgType: 'claude_team' } }).dir;
  fs.mkdirSync(path.join(home, 'Projects', 'Harbor'), { recursive: true });
  harbor = fs.realpathSync.native(path.join(home, 'Projects', 'Harbor'));
  logFile = path.join(home, 'invocations.jsonl');
  managers = [];
  factories = [];
  stores = [];
});

afterEach(async () => {
  for (const tm of managers) await tm.dispose();
  for (const f of factories) await f.killAll();
  for (const s of stores) await s.flush().catch(() => undefined);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  h.cleanup();
});

describe('TerminalManager kind shell', () => {
  it('runs $SHELL -l in the session cwd with the account env (TERM, COLORTERM, MUXCODE_SESSION_ID, scrubbed); no lock, release or tail', async () => {
    const watch = vi.spyOn(fs, 'watch');
    const x = await setup({ accountId: 'acc-work' });
    const acquire = vi.spyOn(x.lock, 'acquire');
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 100, rows: 30 });

    expect(x.factory.calls).toHaveLength(1);
    const call = x.factory.calls[0];
    expect([call.file, call.args, call.cwd, call.name, call.cols, call.rows]).toEqual(['/bin/sh', ['-l'], harbor, 'xterm-256color', 100, 30]);
    expect(call.env).toMatchObject({ TERM: 'xterm-256color', COLORTERM: 'truecolor', MUXCODE_SESSION_ID: x.conv.id, CLAUDE_CONFIG_DIR: workDir, HOME: home });
    for (const key of BAIT_KEYS) expect(call.env, key).not.toHaveProperty(key);
    expect(call.env.PATH.split(':')[0]).toBe('/usr/bin');
    expect(x.release).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
    expect(x.store.getConversation(x.conv.id)!.segments).toEqual([]);
    expect(x.tm.info(terminalId)).toMatchObject({ kind: 'shell', accountId: 'acc-work', conversationId: x.conv.id });

    x.tm.write(terminalId, 'printf "cwd=%s sid=%s cfg=%s term=%s\\n" "$(pwd -P)" "$MUXCODE_SESSION_ID" "$CLAUDE_CONFIG_DIR" "$TERM"\n');
    await waitFor(() => dataOf(x, terminalId).includes(`cwd=${harbor} sid=${x.conv.id} cfg=${workDir} term=xterm-256color`), 'shell output');
    x.tm.resize(terminalId, 120, 40);
    x.tm.resize(terminalId, 0, 40);   // ignored
    expect(call.pty.resizes).toEqual([[120, 40]]);

    x.tm.write(terminalId, 'exit 3\n');
    await waitFor(() => exitsOf(x, terminalId).length === 1, 'terminal.exit');
    expect(exitsOf(x, terminalId)[0].exitCode).toBe(3);
    await x.tm.close(terminalId);   // after the exit: a no-op
    await sleep(60);
    expect(exitsOf(x, terminalId)).toHaveLength(1);
    expect(x.tm.info(terminalId)).toBeUndefined();
    x.tm.write(terminalId, 'ignored\n');
    expect(call.pty.writes).toHaveLength(2);
  });

  it('uses /bin/zsh when SHELL is unset or not absolute, no CLAUDE_CONFIG_DIR for the default account, and 80×24 by default', async () => {
    const x = await setup({ env: { SHELL: 'zsh' } });
    const { terminalId } = await x.tm.open(x.conv.id);
    const call = x.factory.calls[0];
    expect([call.file, call.args, call.cols, call.rows]).toEqual(['/bin/zsh', ['-l'], 80, 24]);
    expect(call.env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(call.env.MUXCODE_SESSION_ID).toBe(x.conv.id);
    await x.tm.close(terminalId);
    expect(exitsOf(x, terminalId)).toHaveLength(1);
  });

  it('rejects an unknown session, a missing cwd and an unknown kind without spawning', async () => {
    const x = await setup();
    await expect(x.tm.open('nope')).rejects.toThrow(/Unknown session/);
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'tmux' as never })).rejects.toThrow(/Unknown terminal kind/);
    fs.rmSync(harbor, { recursive: true });
    await expect(x.tm.open(x.conv.id)).rejects.toThrow(/does not exist/);
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(/does not exist/);
    expect(x.factory.calls).toHaveLength(0);
  });
});

describe('TerminalManager kind claude', () => {
  it('new session: releaseForTerminal, then --session-id <uuid> + model + mode + settings; new segment, lock, banner, scrubbed env', async () => {
    const x = await setup();
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 90, rows: 20, kind: 'claude' });

    expect(x.order).toEqual(['release', 'spawn']);
    expect(x.release).toHaveBeenCalledWith(x.conv.id);
    const call = x.factory.calls[0];
    expect(call.file).toBe(FAKE_CLAUDE_BIN);
    expect(call.args).toEqual(['--session-id', id(1), '--model', MODEL, '--permission-mode', 'default', ...SETTINGS_ARG]);
    expect([call.cwd, call.cols, call.rows]).toEqual([harbor, 90, 20]);
    expect(call.env).toMatchObject({ TERM: 'xterm-256color', COLORTERM: 'truecolor', MUXCODE_SESSION_ID: x.conv.id, HOME: home });
    for (const key of [...BAIT_KEYS, 'CLAUDE_CONFIG_DIR']) expect(call.env, key).not.toHaveProperty(key);

    const transcriptPath = path.join(home, '.claude', 'projects', projectSlug(harbor), `${id(1)}.jsonl`);
    const segments = x.store.getConversation(x.conv.id)!.segments;
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ index: 0, accountId: 'acc-claude', configDir: null, claudeSessionId: id(1), transcriptPath });
    expect(segments[0].handoffMode).toBeUndefined();
    expect(x.lock.holder(id(1))).toBe(`terminal:${terminalId}`);
    expect(x.tm.info(terminalId)).toMatchObject({ kind: 'claude', sessionId: id(1), segmentId: segments[0].id, transcriptPath });
    expect(x.tm.claudeTerminalFor(x.conv.id)).toBe(terminalId);

    await waitFor(() => dataOf(x, terminalId).includes(`session ${id(1)}`), 'banner');
    const banner = dataOf(x, terminalId);
    expect(banner).toContain('config: default profile (CLAUDE_CONFIG_DIR unset)');
    expect(banner).toContain('resume: none (new session)');
    expect(banner).toContain(`term: TERM=xterm-256color COLORTERM=truecolor MUXCODE_SESSION_ID=${x.conv.id}`);
    expect(banner).toContain('alex@example.com');

    x.tm.write(terminalId, 'hello harbor\n');
    await waitFor(() => dataOf(x, terminalId).includes('⏺ Echo: hello harbor'), 'reply');
    expect(readJsonl(transcriptPath).some((r) => r.type === 'user' && r.message?.content === 'hello harbor')).toBe(true);
    expect(readInvocationLog(logFile).at(-1)).toMatchObject({ CLAUDE_CONFIG_DIR: null, CLAUDE_CODE_ENTRYPOINT: null, leakedKeys: [], hasHome: true, hasUser: true });

    await x.tm.close(terminalId);
    expect(call.pty.signals[0]).toBe('SIGHUP');
    expect(isGone(x, 0)).toBe(true);
    expect(exitsOf(x, terminalId)).toHaveLength(1);
    expect(x.lock.holder(id(1))).toBeUndefined();
    expect(x.tm.claudeTerminalFor(x.conv.id)).toBeUndefined();
    expect(x.store.getConversation(x.conv.id)!.segments[0].endedAt).toBeUndefined();   // the session goes on
  });

  it('existing segment: --resume <sid> on the same profile (appends in place), no new segment; a segment without a transcript reuses its id', async () => {
    const x = await setup({ accountId: 'acc-work' });
    const sid = id(900);
    const t = writeTranscript(workDir, { cwd: harbor, sessionId: sid, turns: [{ user: 'first prompt', assistant: 'first answer' }] });
    x.store.appendSegment(x.conv.id, { accountId: 'acc-work', configDir: workDir, claudeSessionId: sid, transcriptPath: t.path, startedAt: Date.now() });
    const before = readJsonl(t.path).length;

    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    const call = x.factory.calls[0];
    expect(x.order).toEqual(['release', 'spawn']);
    expect(call.args).toEqual(['--resume', sid, '--model', MODEL, '--permission-mode', 'default', ...SETTINGS_ARG]);
    expect(call.env.CLAUDE_CONFIG_DIR).toBe(workDir);
    expect(x.store.getConversation(x.conv.id)!.segments).toHaveLength(1);
    expect(x.lock.holder(sid)).toBe(`terminal:${terminalId}`);
    await waitFor(() => dataOf(x, terminalId).includes(`session ${sid}`), 'banner');
    expect(dataOf(x, terminalId)).toContain(`config: CLAUDE_CONFIG_DIR=${workDir}`);
    expect(dataOf(x, terminalId)).toContain(`resume: ${sid}\n`);
    x.tm.write(terminalId, 'second prompt\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: second prompt'), 'reply');
    expect(readJsonl(t.path).length).toBeGreaterThan(before);
    expect(readInvocationLog(logFile).at(-1)).toMatchObject({ CLAUDE_CONFIG_DIR: workDir, leakedKeys: [] });
    await x.tm.close(terminalId);

    // A segment whose process never wrote a transcript: claim the same id instead of resuming (a resume would fail).
    const y = await setup();
    const ghost = id(901);
    const ghostPath = path.join(home, '.claude', 'projects', projectSlug(harbor), `${ghost}.jsonl`);
    y.store.appendSegment(y.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: ghost, transcriptPath: ghostPath, startedAt: Date.now() });
    const r = await y.tm.open(y.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    expect(y.factory.calls[0].args).toEqual(['--session-id', ghost, '--model', MODEL, '--permission-mode', 'default', ...SETTINGS_ARG]);
    expect(y.store.getConversation(y.conv.id)!.segments).toHaveLength(1);
    await y.tm.close(r.terminalId);
  });

  it('releases the chat before spawning; a failed release, a held lock or a live holder spawns nothing; one claude terminal per session', async () => {
    const x = await setup();
    x.release.mockImplementationOnce(async () => {
      x.order.push('release:start');
      await sleep(40);
      x.order.push('release:end');
    });
    const first = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    expect(x.order).toEqual(['release:start', 'release:end', 'spawn']);
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(/already open/);
    const shell = await x.tm.open(x.conv.id);   // a shell beside it is fine
    expect(x.factory.calls).toHaveLength(2);
    await x.tm.close(first.terminalId);
    await x.tm.close(shell.terminalId);

    const y = await setup();
    y.release.mockRejectedValueOnce(new Error('the chat is busy'));
    await expect(y.tm.open(y.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow('the chat is busy');
    expect(y.factory.calls).toHaveLength(0);
    expect(y.store.getConversation(y.conv.id)!.segments).toEqual([]);
    expect(y.tm.claudeTerminalFor(y.conv.id)).toBeUndefined();

    const sid = id(950);
    const t = writeTranscript(path.join(home, '.claude'), { cwd: harbor, sessionId: sid, turns: [{ user: 'q', assistant: 'a' }] });
    y.store.appendSegment(y.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: Date.now() });
    y.lock.acquire(sid, 'chat:other');
    await expect(y.tm.open(y.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(/already running in MuxCode/);
    expect(y.factory.calls).toHaveLength(0);
    y.lock.release(sid, 'chat:other');

    const z = await setup({ tm: { index: { findLiveHolders: async () => [{ configDir: null, pid: 4242 }] } } });
    z.store.appendSegment(z.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: Date.now() });
    await expect(z.tm.open(z.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(/another process \(pid 4242\)/);
    expect(z.factory.calls).toHaveLength(0);
    expect(z.lock.holder(sid)).toBeUndefined();
    // the failed attempts left the slot free
    const ok = await z.tm.open(z.conv.id, { cols: 80, rows: 24, kind: 'shell' });
    await z.tm.close(ok.terminalId);
  });
});

describe('TerminalManager account policy (§0 rule 7)', () => {
  it('claude: an account the project does not allow rejects before the chat is released, the lock is taken or anything spawns', async () => {
    const x = await setup();   // the session's latest segment runs on the personal `claude` account
    const sid = id(960);
    const t = writeTranscript(path.join(home, '.claude'), { cwd: harbor, sessionId: sid, turns: [{ user: 'q', assistant: 'a' }] });
    x.store.appendSegment(x.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: Date.now() });
    const project = x.store.listProjects()[0]!;
    x.store.updateProject(project.id, { allowedAccountIds: ['acc-work'] });
    const acquire = vi.spyOn(x.lock, 'acquire');

    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(`claude is not allowed in ${project.name}`);
    expect(x.release).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(x.factory.calls).toHaveLength(0);
    expect(x.tm.claudeTerminalFor(x.conv.id)).toBeUndefined();
    expect(x.store.getConversation(x.conv.id)!.segments).toHaveLength(1);

    x.store.updateProject(project.id, { allowedAccountIds: ['acc-work', 'acc-claude'] });
    const ok = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    expect(x.factory.calls).toHaveLength(1);
    await x.tm.close(ok.terminalId);
  });

  it('claude: a policy set while the chat was being released still rejects (checked again after the release)', async () => {
    const x = await setup();
    const project = x.store.listProjects()[0]!;
    x.release.mockImplementationOnce(async () => {
      x.store.updateProject(project.id, { allowedAccountIds: ['acc-work'] });
    });
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow(/not allowed/);
    expect(x.factory.calls).toHaveLength(0);
    expect(x.tm.claudeTerminalFor(x.conv.id)).toBeUndefined();
  });

  it('shell: an account the project does not allow rejects without spawning (its CLAUDE_CONFIG_DIR is never exported)', async () => {
    const x = await setup({ accountId: 'acc-work' });
    const project = x.store.listProjects()[0]!;
    x.store.updateProject(project.id, { allowedAccountIds: ['acc-claude'] });
    await expect(x.tm.open(x.conv.id)).rejects.toThrow(`claude-work is not allowed in ${project.name}`);
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'shell' })).rejects.toThrow(/not allowed/);
    expect(x.factory.calls).toHaveLength(0);
    x.store.updateProject(project.id, { allowedAccountIds: undefined });
    const ok = await x.tm.open(x.conv.id);
    expect(x.factory.calls[0]!.env.CLAUDE_CONFIG_DIR).toBe(workDir);
    await x.tm.close(ok.terminalId);
  });

  it('claude: an account that needs sign-in rejects before the chat is released; a shell on it still opens', async () => {
    const x = await setup({ accountId: 'acc-client' });
    fs.mkdirSync(path.join(home, '.claude-client'), { recursive: true });
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' })).rejects.toThrow('claude-client needs sign-in');
    expect(x.release).not.toHaveBeenCalled();
    expect(x.factory.calls).toHaveLength(0);
    const shell = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'shell' });
    expect(x.factory.calls).toHaveLength(1);
    await x.tm.close(shell.terminalId);
  });
});

describe('TerminalManager transcript tail', () => {
  it('reports a limit record appended in chunks exactly once: terminal.limit, endSegment, onBlock (history and duplicates ignored)', async () => {
    const x = await setup();
    const sid = id(700);
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const t = writeTranscript(path.join(home, '.claude'), {
      cwd: harbor, sessionId: sid, turns: [{ user: 'before', assistant: 'ok' }], limit: { rateLimitType: 'seven_day', resetsAt: resetsAt + 86_400 },
    });
    const seg = x.store.appendSegment(x.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: 1 });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    await waitFor(() => dataOf(x, terminalId).includes(`session ${sid}`), 'banner');
    await sleep(120);
    expect(limitsOf(x)).toEqual([]);   // the old seven_day record is history

    const bytes = Buffer.from(`${JSON.stringify(limitRecord({ uuid: 'limit-1', resetsAt, sessionId: sid }))}\n`);
    const cut = bytes.indexOf(Buffer.from('·')) + 1;   // inside the two-byte "·"
    for (const part of [bytes.subarray(0, 25), bytes.subarray(25, cut), bytes.subarray(cut, bytes.length - 1), bytes.subarray(bytes.length - 1)]) {
      fs.appendFileSync(t.path, part);
      await sleep(70);
    }
    await waitFor(() => limitsOf(x).length > 0, 'terminal.limit');
    // the same record again, another uuid with the same kind + resetsAt, and a subagent copy
    fs.appendFileSync(t.path, bytes);
    fs.appendFileSync(t.path, `${JSON.stringify(limitRecord({ uuid: 'limit-2', resetsAt, sessionId: sid }))}\n`);
    const sub = path.join(t.path.replace(/\.jsonl$/, ''), 'subagents');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'agent-a1.jsonl'), `${JSON.stringify({ ...limitRecord({ uuid: 'limit-3', resetsAt, sessionId: sid }), isSidechain: true })}\n`);
    await sleep(300);

    const limits = limitsOf(x);
    expect(limits).toHaveLength(1);
    expect(limits[0]).toMatchObject({ terminalId, conversationId: x.conv.id, block: { accountId: 'acc-claude', kind: 'five_hour', scope: 'account', resetsAt: resetsAt * 1000 } });
    const ended = x.store.getConversation(x.conv.id)!.segments.find((s) => s.id === seg.id)!;
    expect(ended.endReason).toBe('limit_5h');
    expect(typeof ended.endedAt).toBe('number');
    expect(x.blocks).toHaveLength(1);
    expect(x.blocks[0]).toEqual({ block: limits[0].block, o: { terminalId, conversationId: x.conv.id } });

    // a different window later is a new limit, found in a subagent transcript
    fs.appendFileSync(path.join(sub, 'agent-a1.jsonl'), `${JSON.stringify(limitRecord({ uuid: 'limit-4', resetsAt: resetsAt + 7200, rateLimitType: 'seven_day_opus', sessionId: sid }))}\n`);
    await waitFor(() => limitsOf(x).length === 2, 'second terminal.limit');
    expect(limitsOf(x)[1].block).toMatchObject({ kind: 'seven_day_opus', scope: 'model' });
    await x.tm.close(terminalId);
  });

  it('end to end: the fake TUI hits a limit on its first turn -> one terminal.limit', async () => {
    const x = await setup();
    setScenario(path.join(home, '.claude'), 'limit_on_first_turn');
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    x.tm.write(terminalId, 'go\n');
    await waitFor(() => limitsOf(x).length === 1, 'terminal.limit');
    expect(dataOf(x, terminalId)).toContain("You've hit your session limit");
    x.tm.write(terminalId, 'again\n');
    await waitFor(() => (dataOf(x, terminalId).match(/session limit/g) ?? []).length >= 2, 'second limit text');
    await sleep(200);
    expect(limitsOf(x)).toHaveLength(1);   // same kind + resetsAt
    expect(limitsOf(x)[0].block).toMatchObject({ accountId: 'acc-claude', kind: 'five_hour' });
    expect(x.store.getConversation(x.conv.id)!.segments[0].endReason).toBe('limit_5h');
    // The terminal remembers the limit (the "Switch account" banner a moved tab brings back), and so does its tombstone.
    expect(x.tm.info(terminalId)!.limit).toEqual(limitsOf(x)[0].block);
    x.tm.write(terminalId, 'exit\n');
    await waitFor(() => exitsOf(x, terminalId).length === 1, 'the TUI exits by itself');
    expect(x.tm.tombstone(terminalId)).toMatchObject({ kind: 'claude', exitCode: 0, limit: limitsOf(x)[0].block });
    await x.tm.close(terminalId);
    expect(x.tm.tombstone(terminalId)).toBeUndefined();
  });
});

describe('TerminalManager switchAccount', () => {
  it('validates, kills the pty, forks the absolute source transcript on the target with its env, and appends a full_history segment', async () => {
    const x = await setup({ tm: { settings: () => ({ confirmCrossOrgSwitch: true }) as AppSettings } });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    x.tm.write(terminalId, 'the codeword is lighthouse\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: the codeword is lighthouse'), 'first reply');
    const source = x.store.latestSegment(x.conv.id)!;
    const sourceSize = fs.statSync(source.transcriptPath).size;

    await expect(x.tm.switchAccount(terminalId, 'acc-work')).rejects.toThrow(/organisation boundary/);
    await expect(x.tm.switchAccount(terminalId, 'acc-client', { acknowledgeCrossOrg: true })).rejects.toThrow(/needs sign-in/);
    await expect(x.tm.switchAccount(terminalId, 'acc-claude')).rejects.toThrow(/already runs on claude/);
    await expect(x.tm.switchAccount(terminalId, 'acc-missing')).rejects.toThrow(/Unknown account/);
    const project = x.store.listProjects()[0];
    x.store.updateProject(project.id, { allowedAccountIds: ['acc-claude', 'acc-ops'] });
    await expect(x.tm.switchAccount(terminalId, 'acc-work', { acknowledgeCrossOrg: true })).rejects.toThrow(/not allowed/);
    x.store.updateProject(project.id, { allowedAccountIds: undefined });
    expect(x.factory.calls).toHaveLength(1);
    expect(x.factory.calls[0].pty.signals).toEqual([]);
    const shell = await x.tm.open(x.conv.id);
    await expect(x.tm.switchAccount(shell.terminalId, 'acc-work', { acknowledgeCrossOrg: true })).rejects.toThrow(/Only a Claude terminal/);
    await x.tm.close(shell.terminalId);

    const result = await x.tm.switchAccount(terminalId, 'acc-work', { acknowledgeCrossOrg: true });
    expect(result).toEqual({ terminalId });
    expect(x.factory.calls[0].pty.signals[0]).toBe('SIGHUP');
    expect(isGone(x, 0)).toBe(true);
    const next = x.factory.calls[2];
    expect(next.args).toEqual(['--resume', source.transcriptPath, '--fork-session', '--session-id', id(2), '--model', MODEL, '--permission-mode', 'default', ...SETTINGS_ARG]);
    expect(path.isAbsolute(next.args[1])).toBe(true);
    expect(next.file).toBe(FAKE_CLAUDE_BIN);
    expect(next.cwd).toBe(harbor);
    expect(next.env).toMatchObject({ CLAUDE_CONFIG_DIR: workDir, TERM: 'xterm-256color', COLORTERM: 'truecolor', MUXCODE_SESSION_ID: x.conv.id });
    for (const key of BAIT_KEYS) expect(next.env, key).not.toHaveProperty(key);

    const segments = x.store.getConversation(x.conv.id)!.segments;
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ id: source.id, endReason: 'manual' });
    const forkPath = path.join(workDir, 'projects', projectSlug(harbor), `${id(2)}.jsonl`);
    expect(segments[1]).toMatchObject({
      index: 1, accountId: 'acc-work', configDir: workDir, claudeSessionId: id(2), transcriptPath: forkPath, handoffMode: 'full_history', forkedFromSegmentId: source.id,
    });
    expect(x.lock.holder(source.claudeSessionId)).toBeUndefined();
    expect(x.lock.holder(id(2))).toBe(`terminal:${terminalId}`);
    expect(x.tm.info(terminalId)).toMatchObject({ accountId: 'acc-work', sessionId: id(2), segmentId: segments[1].id, transcriptPath: forkPath });
    expect(exitsOf(x, terminalId)).toEqual([]);   // the replaced pty's exit is not the terminal's

    await waitFor(() => dataOf(x, terminalId).includes(`session ${id(2)}`), 'target banner');
    const out = dataOf(x, terminalId);
    expect(out).toContain('Continuing on claude-work');
    // The terminal keeps its id and its mirror: the screen before the switch, the switch line and the new TUI, one offset count.
    const snap = (await x.tm.snapshot(terminalId))!;
    expect(snap.snapshot).toContain('Echo: the codeword is lighthouse');
    expect(snap.snapshot).toContain('Continuing on claude-work');
    expect(snap.offset).toBe(offsetsOf(x, terminalId).at(-1));
    expect(offsetsOf(x, terminalId)).toEqual(runningLengths(x, terminalId));
    expect(out).toContain(`config: CLAUDE_CONFIG_DIR=${workDir}`);
    expect(out).toContain(`resume: ${source.transcriptPath} (fork)`);
    x.tm.write(terminalId, 'what was the codeword?\n');
    await waitFor(() => dataOf(x, terminalId).includes('The codeword is lighthouse.'), 'forked history answer');
    expect(fs.existsSync(forkPath)).toBe(true);
    expect(fs.statSync(source.transcriptPath).size).toBe(sourceSize);   // the source is untouched
    expect(readInvocationLog(logFile).at(-1)).toMatchObject({ CLAUDE_CONFIG_DIR: workDir, leakedKeys: [] });

    await x.tm.close(terminalId);
    expect(exitsOf(x, terminalId)).toHaveLength(1);
    expect(x.lock.holder(id(2))).toBeUndefined();
  });

  it('after a limit: keeps the limit end, needs no acknowledgement within one org, and does not report the copied limit again', async () => {
    const x = await setup();
    setScenario(path.join(home, '.claude'), 'limit_on_first_turn');
    addProfile(home, 'ops', { account: { email: 'alex@example.com', orgType: 'claude_pro' } });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    x.tm.write(terminalId, 'go\n');
    await waitFor(() => limitsOf(x).length === 1, 'terminal.limit');
    const source = x.store.latestSegment(x.conv.id)!;

    expect(x.tm.info(terminalId)!.limit).toMatchObject({ accountId: 'acc-claude' });
    await x.tm.switchAccount(terminalId, 'acc-ops');   // same kind + organization: no acknowledgement needed
    expect(x.tm.info(terminalId)!.limit).toBeUndefined();   // a switch that went through clears it
    const segments = x.store.getConversation(x.conv.id)!.segments;
    expect(segments[0]).toMatchObject({ id: source.id, endReason: 'limit_5h' });
    expect(segments[1]).toMatchObject({ accountId: 'acc-ops', handoffMode: 'full_history', forkedFromSegmentId: source.id });
    expect(x.factory.calls[1].env.CLAUDE_CONFIG_DIR).toBe(path.join(home, '.claude-ops'));
    x.tm.write(terminalId, 'continue please\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: continue please'), 'target reply');
    expect(readJsonl(segments[1].transcriptPath).some((r) => r.isApiErrorMessage)).toBe(true);   // the fork copied the old limit record
    await sleep(250);
    expect(limitsOf(x)).toHaveLength(1);
    expect(x.blocks).toHaveLength(1);
    await x.tm.close(terminalId);
  });

  it('concurrent switches: one wins, the other rejects without touching the terminal; a live holder of the source refuses the switch', async () => {
    let holders: { configDir: string | null; pid: number }[] = [];
    addProfile(home, 'ops', { account: { email: 'alex@example.com', orgType: 'claude_pro' } });
    const x = await setup({ tm: { index: { findLiveHolders: async () => holders } } });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    x.tm.write(terminalId, 'hello\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: hello'), 'reply');
    const ownPid = x.factory.calls[0].pty.pid;
    holders = [{ configDir: null, pid: ownPid }];   // the terminal's own process does not count
    const [a, b] = await Promise.allSettled([
      x.tm.switchAccount(terminalId, 'acc-ops'),
      x.tm.switchAccount(terminalId, 'acc-work', { acknowledgeCrossOrg: true }),
    ]);
    expect(a).toEqual({ status: 'fulfilled', value: { terminalId } });
    expect(b.status).toBe('rejected');
    expect(String((b as PromiseRejectedResult).reason)).toMatch(/already switching/);
    expect(x.factory.calls).toHaveLength(2);
    expect(x.tm.info(terminalId)).toMatchObject({ accountId: 'acc-ops' });
    x.tm.write(terminalId, 'on ops\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: on ops'), 'ops reply');

    holders = [{ configDir: path.join(home, '.claude-ops'), pid: 4242 }];
    await expect(x.tm.switchAccount(terminalId, 'acc-claude')).rejects.toThrow(/another process \(pid 4242\)/);
    expect(x.factory.calls[1].pty.signals).toEqual([]);
    expect(x.tm.info(terminalId)).toMatchObject({ accountId: 'acc-ops' });
    await x.tm.close(terminalId);
  });

  it('without a source transcript it starts a clean session on the target; with confirmCrossOrgSwitch off no acknowledgement is needed', async () => {
    const x = await setup({ tm: { settings: () => ({ confirmCrossOrgSwitch: false }) as AppSettings } });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    await x.tm.switchAccount(terminalId, 'acc-work');
    expect(x.factory.calls[1].args).toEqual(['--session-id', id(2), '--model', MODEL, '--permission-mode', 'default', ...SETTINGS_ARG]);
    expect(x.store.getConversation(x.conv.id)!.segments[1]).toMatchObject({ accountId: 'acc-work', handoffMode: 'clean' });
    await x.tm.close(terminalId);
  });
});

describe('TerminalManager switchAccount: usage limits and models (like SessionManager.continueOn)', () => {
  const block = (accountId: string, o: Partial<LimitBlock> = {}): LimitBlock => ({
    accountId, kind: 'five_hour', scope: 'account', resetsAt: Date.now() + 3_600_000, observedAt: Date.now(), ...o,
  });

  it('refuses a limited target before the TUI stops; an expired block or a block for another model does not refuse', async () => {
    addProfile(home, 'ops', { account: { email: 'alex@example.com', orgType: 'claude_pro' } });
    let states: AccountUsageState[] = [{ accountId: 'acc-ops', probing: false, block: block('acc-ops') }];
    const x = await setup({ tm: { usage: { getAll: () => states } } });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    x.tm.write(terminalId, 'hello\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: hello'), 'reply');

    await expect(x.tm.switchAccount(terminalId, 'acc-ops')).rejects.toThrow(/^claude-ops is limited · resets in /);
    states = [{ accountId: 'acc-ops', probing: false, block: block('acc-ops', { resetsAt: null, scope: 'billing', kind: 'unknown' }) }];
    await expect(x.tm.switchAccount(terminalId, 'acc-ops')).rejects.toThrow(/^claude-ops is limited$/);
    expect(x.factory.calls).toHaveLength(1);
    expect(x.factory.calls[0].pty.signals).toEqual([]);
    expect(x.tm.info(terminalId)).toMatchObject({ accountId: 'acc-claude' });
    expect(x.store.getConversation(x.conv.id)!.segments).toHaveLength(1);
    expect(x.store.latestSegment(x.conv.id)!.endedAt).toBeUndefined();

    // An Opus-only block does not limit this Sonnet session; an expired account block does not either.
    states = [{ accountId: 'acc-ops', probing: false, block: block('acc-ops', { kind: 'seven_day_opus', scope: 'model' }) }];
    await x.tm.switchAccount(terminalId, 'acc-ops');
    expect(x.tm.info(terminalId)).toMatchObject({ accountId: 'acc-ops' });
    states = [{ accountId: 'acc-claude', probing: false, block: block('acc-claude', { resetsAt: Date.now() - 1000 }) }];
    await x.tm.switchAccount(terminalId, 'acc-claude');
    expect(x.tm.info(terminalId)).toMatchObject({ accountId: 'acc-claude' });
    await x.tm.close(terminalId);
  });

  it('without a conversation model: forks with the source transcript tail model, and a model-scoped block applies through it', async () => {
    addProfile(home, 'ops', { account: { email: 'alex@example.com', orgType: 'claude_pro' } });
    let states: AccountUsageState[] = [{ accountId: 'acc-ops', probing: false, block: block('acc-ops', { kind: 'seven_day_opus', scope: 'model' }) }];
    const x = await setup({ tm: { usage: { getAll: () => states } } });
    x.store.updateConversation(x.conv.id, { model: undefined });
    const sid = id(700);
    const t = writeTranscript(path.join(home, '.claude'), { cwd: harbor, sessionId: sid, model: 'claude-opus-4-5', turns: [{ user: 'plan the berth work', assistant: 'Planned.' }] });
    x.store.appendSegment(x.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: Date.now() });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    expect(x.factory.calls[0].args).toEqual(['--resume', sid, '--permission-mode', 'default', ...SETTINGS_ARG]);

    await expect(x.tm.switchAccount(terminalId, 'acc-ops')).rejects.toThrow(/claude-ops is limited/);   // Opus limited, the session runs Opus
    expect(x.factory.calls).toHaveLength(1);
    states = [];
    await x.tm.switchAccount(terminalId, 'acc-ops');
    expect(x.factory.calls[1].args).toEqual(['--resume', t.path, '--fork-session', '--session-id', id(1), '--model', 'claude-opus-4-5', '--permission-mode', 'default', ...SETTINGS_ARG]);
    await x.tm.close(terminalId);
  });

  it("does not pass a model the target's model list lacks, and clears it from the conversation", async () => {
    addProfile(home, 'ops', { account: { email: 'alex@example.com', orgType: 'claude_pro' } });
    const withModels = () => accounts().map((a) => (a.id === 'acc-ops' ? { ...a, models: [{ value: 'default' }, { value: 'opus' }, { value: 'haiku' }] } : a));
    const x = await setup({ tm: { accounts: withModels } });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    x.tm.write(terminalId, 'hello\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: hello'), 'reply');
    const source = x.store.latestSegment(x.conv.id)!;

    await x.tm.switchAccount(terminalId, 'acc-ops');   // claude-sonnet-4-5 is not offered on claude-ops
    expect(x.factory.calls[1].args).toEqual(['--resume', source.transcriptPath, '--fork-session', '--session-id', id(2), '--permission-mode', 'default', ...SETTINGS_ARG]);
    expect(x.store.getConversation(x.conv.id)!.model).toBeUndefined();
    await x.tm.close(terminalId);

    // A model the target offers (same family) is kept.
    const y = await setup({ tm: { accounts: () => accounts().map((a) => (a.id === 'acc-ops' ? { ...a, models: [{ value: 'sonnet' }] } : a)) } });
    const r = await y.tm.open(y.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    await y.tm.switchAccount(r.terminalId, 'acc-ops');
    expect(y.factory.calls[1].args).toContain(MODEL);
    expect(y.store.getConversation(y.conv.id)!.model).toBe(MODEL);
    await y.tm.close(r.terminalId);
  });

  it('a claude terminal exit asks the sessions to refresh the chat history; a shell exit does not', async () => {
    const x = await setup();
    const shell = await x.tm.open(x.conv.id);
    await x.tm.close(shell.terminalId);
    expect(x.refresh).not.toHaveBeenCalled();
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    x.tm.write(terminalId, 'hello\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: hello'), 'reply');
    expect(x.refresh).not.toHaveBeenCalled();
    await x.tm.close(terminalId);
    expect(x.refresh).toHaveBeenCalledTimes(1);
    expect(x.refresh).toHaveBeenCalledWith(x.conv.id);
  });
});

describe('TerminalManager close / dispose', () => {
  it('close: SIGHUP, SIGKILL after the grace period; watchers and polling stop; lock released; exit once', async () => {
    const watchers: fs.FSWatcher[] = [];
    const realWatch = fs.watch.bind(fs) as (...a: unknown[]) => fs.FSWatcher;
    vi.spyOn(fs, 'watch').mockImplementation(((...a: unknown[]) => {
      const w = realWatch(...a);
      vi.spyOn(w, 'close');
      watchers.push(w);
      return w;
    }) as typeof fs.watch);
    // A TUI that ignores SIGHUP.
    const stubborn = path.join(home, 'stubborn-claude.mjs');
    fs.writeFileSync(stubborn, "#!/usr/bin/env node\nprocess.on('SIGHUP', () => process.stdout.write('ignoring SIGHUP\\n'));\nprocess.stdout.write('stubborn ready\\n');\nsetInterval(() => {}, 1000);\n", { mode: 0o755 });
    const x = await setup({ tm: { binary: () => ({ path: stubborn, version: null, source: 'custom' }), killGraceMs: 200 } });
    const sessionDir = path.join(home, '.claude', 'projects', projectSlug(harbor), id(1));
    fs.mkdirSync(path.join(sessionDir, 'subagents'), { recursive: true });

    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    await waitFor(() => dataOf(x, terminalId).includes('stubborn ready'), 'ready');
    expect(watchers).toHaveLength(2);
    const started = Date.now();
    await x.tm.close(terminalId);
    expect(Date.now() - started).toBeGreaterThanOrEqual(180);
    expect(x.factory.calls[0].pty.signals).toEqual(['SIGHUP', 'SIGKILL']);
    expect(isGone(x, 0)).toBe(true);
    expect(watchers.every((w) => vi.mocked(w.close).mock.calls.length > 0)).toBe(true);
    expect(exitsOf(x, terminalId)).toEqual([{ type: 'terminal.exit', terminalId, exitCode: null }]);
    expect(x.lock.holder(id(1))).toBeUndefined();

    const watchCalls = watchers.length;
    fs.appendFileSync(`${sessionDir}.jsonl`, `${JSON.stringify(limitRecord({ uuid: 'late', resetsAt: Math.floor(Date.now() / 1000) + 60 }))}\n`);
    await sleep(250);
    expect(limitsOf(x)).toEqual([]);
    expect(watchers).toHaveLength(watchCalls);   // no pass re-created a watcher
    await x.tm.close(terminalId);   // idempotent
    expect(exitsOf(x, terminalId)).toHaveLength(1);
  });

  it('dispose closes every terminal and refuses new ones', async () => {
    const x = await setup();
    const a = await x.tm.open(x.conv.id);
    const b = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    await waitFor(() => dataOf(x, b.terminalId).includes('session '), 'banner');
    await x.tm.dispose();
    expect(isGone(x, 0) && isGone(x, 1)).toBe(true);
    expect(exitsOf(x, a.terminalId)).toHaveLength(1);
    expect(exitsOf(x, b.terminalId)).toHaveLength(1);
    await expect(x.tm.open(x.conv.id)).rejects.toThrow(/shut down/);
  });

  it('delivers output produced before open() resolved right after it, in order', async () => {
    const x = await setup();
    const early = x.factory.spawn;
    const spawn: TerminalManagerOptions['spawn'] = (file, args, o) => {
      const pty = early(file, args, o);
      return {
        get pid() {
          return pty.pid;
        },
        onData(cb) {
          queueMicrotask(() => {
            cb('early-1 ');
            cb('early-2');
          });
          return pty.onData(cb);
        },
        onExit: (cb) => pty.onExit(cb),
        write: (d) => pty.write(d),
        resize: (c, r) => pty.resize(c, r),
        kill: (s) => pty.kill(s),
      };
    };
    const y = await setup({ tm: { spawn } });
    void x;
    let known: string | undefined;
    const seen: { known: boolean; data: string }[] = [];
    y.tm.on('event', (e: MuxEvent) => {
      if (e.type === 'terminal.data') seen.push({ known: e.terminalId === known, data: e.data });
    });
    const { terminalId } = await y.tm.open(y.conv.id);
    known = terminalId;
    expect(seen).toEqual([]);
    await waitFor(() => seen.length > 0, 'queued output');
    expect(seen[0]).toEqual({ known: true, data: 'early-1 early-2' });
    await y.tm.close(terminalId);
  });
});

describe('TerminalManager mirror (§5.9): the screen in main, offsets, snapshots and the repaint nudge', () => {
  const req = createRequire(import.meta.url);
  const { Terminal } = req('@xterm/headless') as typeof import('@xterm/headless');
  const xterm = (cols: number, rows: number) => new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true, logLevel: 'off' });
  const feed = (t: InstanceType<typeof Terminal>, data: string) => new Promise<void>((resolve) => t.write(data, resolve));
  const screen = (t: InstanceType<typeof Terminal>) => {
    const b = t.buffer.active;
    const lines: string[] = [];
    for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)!.translateToString(true));
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
  };

  it('every chunk carries its offset, the running length of the output; chunks merged before open() returned carry the later one', async () => {
    const x = await setup();
    const early = x.factory.spawn;
    const spawn: TerminalManagerOptions['spawn'] = (file, args, o) => {
      const pty = early(file, args, o);
      return {
        get pid() {
          return pty.pid;
        },
        onData(cb) {
          queueMicrotask(() => {
            cb('early-1 ');
            cb('early-2');
          });
          return pty.onData(cb);
        },
        onExit: (cb) => pty.onExit(cb),
        write: (d) => pty.write(d),
        resize: (c, r) => pty.resize(c, r),
        kill: (s) => pty.kill(s),
      };
    };
    const y = await setup({ tm: { spawn } });
    const { terminalId } = await y.tm.open(y.conv.id);
    await waitFor(() => offsetsOf(y, terminalId).length > 0, 'queued output');
    expect(y.events.find((e) => e.type === 'terminal.data')).toEqual({ type: 'terminal.data', terminalId, data: 'early-1 early-2', offset: 15 });
    y.tm.write(terminalId, 'echo one; echo two; echo three\n');
    await waitFor(() => dataOf(y, terminalId).includes('three\n'), 'later output');
    const offsets = offsetsOf(y, terminalId);
    expect(offsets).toEqual(runningLengths(y, terminalId));
    expect(offsets.every((n, i) => i === 0 || n! > offsets[i - 1]!)).toBe(true);
    await y.tm.close(terminalId);
    void x;
  });

  it('snapshot is the screen exactly up to its offset while output still arrives: with the output after it, nothing twice or missing', async () => {
    const x = await setup();
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 60, rows: 12 });
    // A pause in the middle, so there is always output after the snapshot however slow the machine is.
    x.tm.write(terminalId, 'i=0; while [ $i -lt 2500 ]; do echo "row $i"; i=$((i+1)); [ $i -eq 1200 ] && sleep 1; done; echo done-marker\n');
    await waitFor(() => dataOf(x, terminalId).includes('row 300'), 'output under way');
    const snap = (await x.tm.snapshot(terminalId))!;
    await waitFor(() => dataOf(x, terminalId).includes('done-marker'), 'the loop ends');
    const events = x.events.filter((e): e is Extract<MuxEvent, { type: 'terminal.data' }> => e.type === 'terminal.data' && e.terminalId === terminalId);
    expect(events.some((e) => e.offset! <= snap.offset)).toBe(true);
    expect(events.some((e) => e.offset! > snap.offset)).toBe(true);
    // The offset falls on a chunk boundary: the snapshot never holds part of a chunk.
    expect(events.some((e) => e.offset === snap.offset)).toBe(true);
    const adopted = xterm(snap.cols, snap.rows);
    await feed(adopted, snap.snapshot);
    for (const e of events) if (e.offset! > snap.offset) await feed(adopted, e.data);
    const reference = xterm(60, 12);
    for (const e of events) await feed(reference, e.data);
    expect(screen(adopted).slice(-1500)).toEqual(screen(reference).slice(-1500));
    expect(await x.tm.snapshot('term-nope')).toBeUndefined();
    await x.tm.close(terminalId);
    expect(await x.tm.snapshot(terminalId)).toBeUndefined();
  });

  it('never answers for the window: a DA or DSR query in the output writes nothing into the pty', async () => {
    const x = await setup();
    const { terminalId } = await x.tm.open(x.conv.id);
    const command = "printf '\\033[c\\033[>c\\033[6n\\033[5n'; echo asked\n";
    x.tm.write(terminalId, command);
    await waitFor(() => dataOf(x, terminalId).includes('asked'), 'the queries printed');
    await x.tm.snapshot(terminalId);   // everything parsed by the mirror
    await sleep(50);
    expect(x.factory.calls[0].pty.writes).toEqual([command]);
    await x.tm.close(terminalId);
  });

  it('repaint: an unchanged size becomes two real changes 80 ms apart; a new size is one; a resize meanwhile replaces the restore', async () => {
    const x = await setup();
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24 });
    const resizes = x.factory.calls[0].pty.resizes;
    x.tm.resize(terminalId, 80, 24, { repaint: true });
    expect(resizes).toEqual([[80, 23]]);
    expect((await x.tm.snapshot(terminalId))!.rows).toBe(24);   // the mirror keeps the real size, like the window's xterm
    await sleep(40);
    expect(resizes).toEqual([[80, 23]]);
    await waitFor(() => resizes.length === 2, 'the restore');
    expect(resizes).toEqual([[80, 23], [80, 24]]);

    x.tm.resize(terminalId, 100, 30, { repaint: true });
    await sleep(120);
    expect(resizes.slice(2)).toEqual([[100, 30]]);

    x.tm.resize(terminalId, 100, 30, { repaint: true });
    x.tm.resize(terminalId, 90, 20);
    await sleep(120);
    expect(resizes.slice(3)).toEqual([[100, 29], [90, 20]]);

    x.tm.resize(terminalId, 90, 20);   // a plain resize to the same size is passed on once, as before
    x.tm.resize(terminalId, 90, 1);
    x.tm.resize(terminalId, 90, 1, { repaint: true });   // one row: the nudge goes up
    await sleep(120);
    expect(resizes.slice(5)).toEqual([[90, 20], [90, 1], [90, 2], [90, 1]]);
    await x.tm.close(terminalId);
  });
});

describe('TerminalManager tombstones (§5.9): a terminal that ended by itself keeps its last screen for a while', () => {
  const endedShell = async (x: Harness, conversationId: string, script = 'exit 0') => {
    const { terminalId } = await x.tm.open(conversationId, { cols: 70, rows: 20 });
    x.tm.write(terminalId, `${script}\n`);
    await waitFor(() => exitsOf(x, terminalId).length === 1, 'the shell exits');
    return terminalId;
  };

  it('keeps the screen, the exit code and the kind; terminal.exit finds it; closing its tab lets it go', async () => {
    const x = await setup();
    const dropped: string[] = [];
    x.tm.on('dropped', (terminalId: string) => dropped.push(terminalId));
    const atExit: (number | null | undefined)[] = [];
    x.tm.on('event', (e: MuxEvent) => {
      if (e.type === 'terminal.exit') atExit.push(x.tm.tombstone(e.terminalId)?.exitCode);
    });
    const terminalId = await endedShell(x, x.conv.id, 'echo "last words before the exit"; exit 3');
    expect(atExit).toEqual([3]);
    const g = x.tm.tombstone(terminalId)!;
    expect(g).toMatchObject({ terminalId, conversationId: x.conv.id, kind: 'shell', exitCode: 3 });
    expect(g.limit).toBeUndefined();
    expect(g.snapshot.snapshot).toContain('last words before the exit');
    expect(g.snapshot.offset).toBe(offsetsOf(x, terminalId).at(-1));
    expect([g.snapshot.cols, g.snapshot.rows]).toEqual([70, 20]);
    expect(await x.tm.snapshot(terminalId)).toEqual(g.snapshot);
    expect(x.tm.info(terminalId)).toBeUndefined();
    expect(x.tm.tombstones(x.conv.id)).toEqual([g]);
    x.tm.write(terminalId, 'ignored\n');   // nothing to write to
    x.tm.resize(terminalId, 100, 30);
    await x.tm.close(terminalId);
    expect(x.tm.tombstone(terminalId)).toBeUndefined();
    expect(dropped).toEqual([terminalId]);
    await x.tm.close(terminalId);
    expect(dropped).toEqual([terminalId]);
  });

  it('a terminal its window closed, or one stopped by a shutdown, leaves none', async () => {
    const x = await setup();
    const a = await x.tm.open(x.conv.id);
    x.tm.write(a.terminalId, 'echo up\n');
    await waitFor(() => dataOf(x, a.terminalId).includes('up'), 'output');
    await x.tm.close(a.terminalId);
    expect(x.tm.tombstone(a.terminalId)).toBeUndefined();
    const b = await x.tm.open(x.conv.id);
    const c = await endedShell(x, x.conv.id);
    expect(x.tm.tombstone(c)).toBeDefined();
    await x.tm.dispose();
    expect(x.tm.tombstone(b.terminalId)).toBeUndefined();
    expect(x.tm.tombstones(x.conv.id)).toEqual([]);   // a shutdown lets every one go
  });

  it('keeps the newest per session and in all, each for TERMINAL_TOMBSTONE_MS; a session\'s go together', async () => {
    let now = Date.now();
    const x = await setup({ tm: { now: () => now, tombstones: { perSession: 3, max: 4 } } });
    const other = x.store.createConversation({ projectId: x.conv.projectId, permissionMode: 'default', origin: 'app', initialAccountId: 'acc-claude' });
    const dropped: string[] = [];
    x.tm.on('dropped', (terminalId: string) => dropped.push(terminalId));
    const a: string[] = [];
    for (let i = 0; i < 4; i++) a.push(await endedShell(x, x.conv.id));
    expect(x.tm.tombstones(x.conv.id).map((g) => g.terminalId)).toEqual(a.slice(1));
    expect(dropped).toEqual([a[0]]);
    const b = [await endedShell(x, other.id), await endedShell(x, other.id)];
    expect(dropped).toEqual([a[0], a[1]]);   // four in all: the oldest went
    expect(x.tm.tombstones(x.conv.id).map((g) => g.terminalId)).toEqual([a[2], a[3]]);
    expect(x.tm.tombstones(other.id).map((g) => g.terminalId)).toEqual(b);
    x.tm.dropTombstones(other.id);
    expect(x.tm.tombstones(other.id)).toEqual([]);
    expect(dropped.slice(2)).toEqual(b);
    now += TERMINAL_TOMBSTONE_MS - 1;
    x.tm.pruneTombstones();
    expect(x.tm.tombstones(x.conv.id)).toHaveLength(2);
    now += 1;
    expect(x.tm.tombstone(a[2]!)).toBeUndefined();   // any read lets the old ones go
    expect(x.tm.tombstones(x.conv.id)).toEqual([]);
    expect(dropped.slice(4)).toEqual([a[2], a[3]]);
  });
});

describe('process groups (withGroupKill: MCP servers and tool children die with the pty)', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  };

  it('close escalates to SIGKILL for the whole group of a pty that ignores SIGHUP', async () => {
    // A TUI that ignores SIGHUP and started a child that ignores it too (like an MCP server), without holding the pty's pipes.
    const tui = path.join(home, 'tui-with-child.mjs');
    fs.writeFileSync(tui, [
      '#!/usr/bin/env node',
      "import { spawn } from 'node:child_process';",
      "process.on('SIGHUP', () => {});",
      "const c = spawn(process.execPath, ['-e', \"process.on('SIGHUP', () => {}); setInterval(() => {}, 1000);\"], { stdio: 'ignore' });",
      "process.stdout.write('child ' + c.pid + '\\n');",
      'setInterval(() => {}, 1000);',
      '',
    ].join('\n'), { mode: 0o755 });
    const detached = childPtyFactory(undefined, { detached: true });
    factories.push(detached);
    const x = await setup({ tm: { binary: () => ({ path: tui, version: null, source: 'custom' }), killGraceMs: 150, spawn: (f, a, o) => withGroupKill(detached.spawn(f, a, o)) } });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude' });
    const child = Number((await waitFor(() => /child (\d+)/.exec(dataOf(x, terminalId)), 'the child pid'))[1]);
    try {
      expect(alive(child)).toBe(true);
      await x.tm.close(terminalId);
      expect(detached.calls[0]!.pty.signals).toEqual(['SIGHUP']);   // SIGKILL went to the group, not through the leader's kill()
      await waitFor(() => !alive(child), 'the child is gone', 2000);
      expect(exitsOf(x, terminalId)).toHaveLength(1);
    } finally {
      try { process.kill(child, 'SIGKILL'); } catch { /* gone */ }
    }
  });

  it('passes other signals to the pty, and falls back to its kill when there is no such group', () => {
    const calls: string[] = [];
    const inner = { pid: 2 ** 22 + 12_345, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write: () => {}, resize: () => {}, kill: (sig?: string) => void calls.push(sig ?? 'default') };
    const pty = withGroupKill(inner);
    expect(pty.pid).toBe(inner.pid);
    pty.kill('SIGHUP');
    pty.kill();
    pty.kill('SIGKILL');                                            // no process group with that id: the pty's own kill
    expect(calls).toEqual(['SIGHUP', 'default', 'SIGKILL']);
  });
});

describe('node-pty loading', () => {
  it('is required lazily inside ptyFactory only (it is built for Electron ABI and never loads under vitest)', () => {
    const dir = path.resolve(__dirname, '../../../../src/main/terminal');
    for (const file of fs.readdirSync(dir)) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(src, file).not.toMatch(/from\s+['"]node-pty['"]|import\(\s*['"]node-pty['"]\s*\)/);
      if (file !== 'ptyFactory.ts') expect(src, file).not.toMatch(/['"]node-pty['"]/);
    }
    const factory = fs.readFileSync(path.join(dir, 'ptyFactory.ts'), 'utf8');
    expect(factory).toMatch(/function loadNodePty\(\)[\s\S]*req\('node-pty'\)/);
  });
});

// ---- adversarial review ----

const claudeKind = { cols: 80, rows: 24, kind: 'claude' as const };

/** A TUI stand-in that ignores SIGHUP (only SIGKILL ends it). */
function stubbornBinary(): TerminalManagerOptions['binary'] {
  const file = path.join(home, 'stubborn-claude.mjs');
  fs.writeFileSync(file, "#!/usr/bin/env node\nprocess.on('SIGHUP', () => process.stdout.write('ignoring SIGHUP\\n'));\nprocess.stdout.write('stubborn ready\\n');\nsetInterval(() => {}, 1000);\n", { mode: 0o755 });
  return () => ({ path: file, version: null, source: 'custom' });
}

function spyWatchers(): fs.FSWatcher[] {
  const watchers: fs.FSWatcher[] = [];
  const realWatch = fs.watch.bind(fs) as (...a: unknown[]) => fs.FSWatcher;
  vi.spyOn(fs, 'watch').mockImplementation(((...a: unknown[]) => {
    const w = realWatch(...a);
    vi.spyOn(w, 'close');
    watchers.push(w);
    return w;
  }) as typeof fs.watch);
  return watchers;
}

describe('TerminalManager adversarial: kinds and single writer', () => {
  it('a claude typed in the shell runs on the session account: exact CLAUDE_CONFIG_DIR, unset for the default, no SDK markers, no leaks, no lock', async () => {
    for (const [accountId, expected] of [['acc-work', () => workDir], ['acc-claude', () => null]] as const) {
      const x = await setup({ accountId });
      const acquire = vi.spyOn(x.lock, 'acquire');
      const { terminalId } = await x.tm.open(x.conv.id);
      const before = readInvocationLog(logFile).length;
      x.tm.write(terminalId, `'${FAKE_CLAUDE_BIN}' -p 'hello from the shell' --permission-mode default; echo "rc=$?"\n`);
      await waitFor(() => /rc=\d+/.test(dataOf(x, terminalId)), `claude -p in the ${accountId} shell`);
      expect(dataOf(x, terminalId)).toContain('rc=0');
      const invocations = readInvocationLog(logFile).slice(before);
      expect(invocations).toHaveLength(1);
      expect(invocations[0]).toMatchObject({ CLAUDE_CONFIG_DIR: expected(), CLAUDE_CODE_ENTRYPOINT: null, leakedKeys: [], hasHome: true, hasUser: true });
      expect(acquire).not.toHaveBeenCalled();
      expect(x.release).not.toHaveBeenCalled();
      await x.tm.close(terminalId);
    }
  });

  it('claude kind: a missing binary, a disconnected account or an invalid config dir rejects before the chat is released', async () => {
    const x = await setup({ tm: { binary: () => ({ path: '', version: null, source: 'bundled' }) } });
    await expect(x.tm.open(x.conv.id, claudeKind)).rejects.toThrow(/No Claude Code binary/);
    const y = await setup({ accountId: 'acc-gone' });
    await expect(y.tm.open(y.conv.id, claudeKind)).rejects.toThrow(/not connected/);
    const z = await setup({
      tm: { accounts: () => accounts().map((a) => (a.id === 'acc-claude' ? { ...a, configDir: `${home}/.claude-bad/` } : a)) },
    });
    await expect(z.tm.open(z.conv.id, claudeKind)).rejects.toThrow(/must not end with/);
    for (const r of [x, y, z]) {
      expect(r.release).not.toHaveBeenCalled();
      expect(r.factory.calls).toHaveLength(0);
      expect(r.tm.claudeTerminalFor(r.conv.id)).toBeUndefined();
      expect(r.store.getConversation(r.conv.id)!.segments).toEqual([]);
    }
  });

  it('always passes --permission-mode, falling back to settings.defaultPermissionMode for a record without one', async () => {
    const x = await setup({ tm: { settings: () => ({ confirmCrossOrgSwitch: true, defaultPermissionMode: 'acceptEdits' }) as AppSettings } });
    const real = x.store.getConversation.bind(x.store);
    vi.spyOn(x.store, 'getConversation').mockImplementation((cid: string) => {
      const c = real(cid);
      if (c) delete (c as Partial<Conversation>).permissionMode;
      return c;
    });
    const { terminalId } = await x.tm.open(x.conv.id, claudeKind);
    expect(x.factory.calls[0].args).toEqual(['--session-id', id(1), '--model', MODEL, '--permission-mode', 'acceptEdits', ...SETTINGS_ARG]);
    await x.tm.close(terminalId);
  });

  it('dispose while the live-holder check is pending: no pty is started (dispose could never close it)', async () => {
    let resolveHolders: ((v: { configDir: string | null; pid: number }[]) => void) | undefined;
    const x = await setup({ tm: { index: { findLiveHolders: () => new Promise((r) => (resolveHolders = r)) } } });
    const sid = id(960);
    const t = writeTranscript(path.join(home, '.claude'), { cwd: harbor, sessionId: sid, turns: [{ user: 'q', assistant: 'a' }] });
    x.store.appendSegment(x.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: Date.now() });
    const opening = x.tm.open(x.conv.id, claudeKind);
    const settled = opening.then(() => 'opened', (e: unknown) => String(e));
    await waitFor(() => resolveHolders, 'holder check');
    await x.tm.dispose();
    resolveHolders!([]);
    expect(await settled).toMatch(/shut down/);
    expect(x.factory.calls).toHaveLength(0);
    expect(x.lock.holder(sid)).toBeUndefined();
    expect(x.tm.claudeTerminalFor(x.conv.id)).toBeUndefined();
  });

  it('open (claude) failing after the spawn kills the pty, closes the watchers, frees lock and slot, and emits nothing', async () => {
    const watchers = spyWatchers();
    const x = await setup();
    fs.mkdirSync(path.join(home, '.claude', 'projects', projectSlug(harbor)), { recursive: true });
    vi.spyOn(x.store, 'appendSegment').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    await expect(x.tm.open(x.conv.id, claudeKind)).rejects.toThrow('disk full');
    expect(x.factory.calls).toHaveLength(1);
    await x.factory.calls[0].pty.exited;
    expect(x.factory.calls[0].pty.signals).toContain('SIGKILL');
    expect(watchers.length).toBeGreaterThan(0);
    expect(watchers.every((w) => vi.mocked(w.close).mock.calls.length > 0)).toBe(true);
    expect(x.lock.holder(id(1))).toBeUndefined();
    expect(x.tm.claudeTerminalFor(x.conv.id)).toBeUndefined();
    await sleep(100);
    expect(x.events.filter((e) => e.type.startsWith('terminal.'))).toEqual([]);
  });
});

describe('TerminalManager adversarial: transcript tail and limits', () => {
  it('takes the tail offsets before the TUI starts: a limit appended at spawn time is reported', async () => {
    const x = await setup();
    const sid = id(970);
    const t = writeTranscript(path.join(home, '.claude'), { cwd: harbor, sessionId: sid, turns: [{ user: 'q', assistant: 'a' }] });
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const y = await setup({
      tm: {
        spawn: (file, args, o) => {
          fs.appendFileSync(t.path, `${JSON.stringify(limitRecord({ uuid: 'at-spawn', resetsAt, sessionId: sid }))}\n`);   // a TUI that writes at once
          return x.factory.spawn(file, args, o);
        },
      },
    });
    y.store.appendSegment(y.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: 1 });
    const { terminalId } = await y.tm.open(y.conv.id, claudeKind);
    await waitFor(() => limitsOf(y).length === 1, 'terminal.limit');
    expect(limitsOf(y)[0].block).toMatchObject({ kind: 'five_hour', resetsAt: resetsAt * 1000 });
    await y.tm.close(terminalId);
  });

  it('after a real reply the same block is new again (Fable: resetsAt null); sidechain, synthetic or late replies do not reopen it', async () => {
    const x = await setup();
    const sid = id(710);
    const t = writeTranscript(path.join(home, '.claude'), { cwd: harbor, sessionId: sid, turns: [{ user: 'before', assistant: 'ok' }] });
    x.store.appendSegment(x.conv.id, { accountId: 'acc-claude', configDir: null, claudeSessionId: sid, transcriptPath: t.path, startedAt: 1 });
    const { terminalId } = await x.tm.open(x.conv.id, claudeKind);
    await waitFor(() => dataOf(x, terminalId).includes(`session ${sid}`), 'banner');
    let clock = Date.now() + 1000;
    const at = () => new Date((clock += 1000)).toISOString();
    const base = { parentUuid: null, isSidechain: false, userType: 'external', cwd: harbor, sessionId: sid, version: '2.1.273', type: 'assistant' };
    const fable = (uuid: string) => ({
      ...base, uuid, timestamp: at(), error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429,
      errorDetails: '429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limited"}}',
      message: { model: '<synthetic>', role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text', text: "You've reached your Fable limit. Switch to another model, or manage usage credits at claude.ai/settings/usage" }] },
    });
    const reply = (uuid: string, o: Record<string, unknown> = {}) => ({
      ...base, uuid, timestamp: at(), message: { model: MODEL, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] }, ...o,
    });
    const append = (r: object) => fs.appendFileSync(t.path, `${JSON.stringify(r)}\n`);

    append(fable('f-1'));
    await waitFor(() => limitsOf(x).length === 1, 'first Fable limit');
    append(fable('f-2'));
    append(reply('r-side', { isSidechain: true }));
    append(reply('r-synthetic', { message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'No response requested.' }] } }));
    append(fable('f-3'));
    await sleep(250);
    expect(limitsOf(x)).toHaveLength(1);

    append(reply('r-main'));
    append(fable('f-4'));
    await waitFor(() => limitsOf(x).length === 2, 'Fable limit after a real reply');
    expect(limitsOf(x)[1].block).toMatchObject({ accountId: 'acc-claude', kind: 'seven_day_overage_included', scope: 'model', resetsAt: null });

    append(reply('r-late', { timestamp: new Date(clock - 5000).toISOString() }));   // finished before f-4, written after it
    append(fable('f-5'));
    await sleep(250);
    expect(limitsOf(x)).toHaveLength(2);
    expect(x.blocks).toHaveLength(2);
    expect(x.store.getConversation(x.conv.id)!.segments[0].endReason).toBe('limit_model');
    await x.tm.close(terminalId);
  });

  it('A -> B -> A: a block already reported for A is reported again for the new segment on A', async () => {
    const claudeDir = path.join(home, '.claude');
    const resetsAtMs = Math.ceil((Date.now() + 3 * 3600e3) / 60e3) * 60e3;
    setUsage(claudeDir, {
      five_hour: { utilization: 100, resets_at: new Date(resetsAtMs).toISOString() },
      seven_day: { utilization: 40, resets_at: new Date(resetsAtMs + 86_400e3).toISOString() },
    });
    setScenario(claudeDir, 'limit_on_first_turn');
    addProfile(home, 'ops', { account: { email: 'alex@example.com', orgType: 'claude_pro' } });
    const x = await setup();
    const { terminalId } = await x.tm.open(x.conv.id, claudeKind);
    x.tm.write(terminalId, 'go\n');
    await waitFor(() => limitsOf(x).length === 1, 'limit on A');
    await x.tm.switchAccount(terminalId, 'acc-ops');
    await waitFor(() => dataOf(x, terminalId).includes(`session ${id(2)}`), 'B banner');
    await x.tm.switchAccount(terminalId, 'acc-claude');   // straight back, nothing sent on B
    await waitFor(() => dataOf(x, terminalId).includes(`session ${id(3)}`), 'A banner');
    x.tm.write(terminalId, 'again on A\n');
    await waitFor(() => limitsOf(x).length === 2, 'limit on A again');
    expect(limitsOf(x)[1].block).toMatchObject({ accountId: 'acc-claude', kind: 'five_hour', resetsAt: limitsOf(x)[0].block.resetsAt });
    const segments = x.store.getConversation(x.conv.id)!.segments;
    expect(segments.map((s) => [s.accountId, s.endReason])).toEqual([['acc-claude', 'limit_5h'], ['acc-ops', 'manual'], ['acc-claude', 'limit_5h']]);
    expect(x.blocks).toHaveLength(2);
    await x.tm.close(terminalId);
  });

  it('endReasonForBlock maps windows to segment end reasons', () => {
    const b = (kind: LimitBlock['kind'], scope: LimitBlock['scope']): LimitBlock => ({ accountId: 'a', kind, scope, resetsAt: null, observedAt: 1 });
    expect(endReasonForBlock(b('five_hour', 'account'))).toBe('limit_5h');
    expect(endReasonForBlock(b('seven_day', 'account'))).toBe('limit_week');
    expect(endReasonForBlock(b('seven_day_opus', 'model'))).toBe('limit_model');
    expect(endReasonForBlock(b('model:Fable', 'model'))).toBe('limit_model');
    expect(endReasonForBlock(b('unknown', 'model'))).toBe('limit_model');
    expect(endReasonForBlock(b('unknown', 'billing'))).toBe('limit_5h');
  });
});

describe('TerminalManager adversarial: switchAccount and shutdown', () => {
  it('crossesOrgBoundary: only a known, equal kind and organizationUuid stay inside one organization', () => {
    const personal = account({ id: 'a', alias: 'claude', configDir: null, identity: { organizationUuid: 'org-1' } });
    expect(crossesOrgBoundary(personal, { ...personal, id: 'b' })).toBe(false);
    expect(crossesOrgBoundary(personal, { ...personal, identity: { organizationUuid: 'org-2' } })).toBe(true);
    expect(crossesOrgBoundary(personal, { ...personal, kind: 'organization' })).toBe(true);
    expect(crossesOrgBoundary({ ...personal, kind: 'unknown' }, { ...personal, kind: 'unknown' })).toBe(true);
    expect(crossesOrgBoundary({ ...personal, identity: {} }, { ...personal, identity: {} })).toBe(true);
    expect(crossesOrgBoundary(personal, { ...personal, identity: {} })).toBe(true);
    expect(crossesOrgBoundary(undefined, personal)).toBe(true);
  });

  it('a live holder of the source session refuses the switch even before its transcript exists', async () => {
    let holders: { configDir: string | null; pid: number }[] = [];
    const x = await setup({ tm: { index: { findLiveHolders: async () => holders } } });
    const { terminalId } = await x.tm.open(x.conv.id, claudeKind);
    holders = [{ configDir: null, pid: 4242 }];
    await expect(x.tm.switchAccount(terminalId, 'acc-ops')).rejects.toThrow(/another process \(pid 4242\)/);
    expect(x.factory.calls).toHaveLength(1);
    expect(x.factory.calls[0].pty.signals).toEqual([]);
    expect(x.tm.info(terminalId)).toMatchObject({ accountId: 'acc-claude', sessionId: id(1) });
    await x.tm.close(terminalId);
  });

  it('decides fork vs clean after the kill: a transcript the TUI wrote on its way out is forked', async () => {
    const transcript = path.join(home, '.claude', 'projects', projectSlug(harbor), `${id(1)}.jsonl`);
    const record = { type: 'user', uuid: 'u-last', sessionId: id(1), cwd: harbor, timestamp: new Date().toISOString(), message: { role: 'user', content: 'last words' } };
    const file = path.join(home, 'writes-on-hup.mjs');
    // The handler goes in BEFORE "ready": the test sends SIGHUP as soon as it reads "ready", and a child descheduled between the two
    // statements (a loaded machine) died of the default SIGHUP without writing, which is a legitimately clean start.
    fs.writeFileSync(file, [
      '#!/usr/bin/env node',
      "import fs from 'node:fs';",
      `const transcript = ${JSON.stringify(transcript)};`,
      `process.on('SIGHUP', () => { if (process.argv.includes(${JSON.stringify(id(1))})) { fs.mkdirSync(${JSON.stringify(path.dirname(transcript))}, { recursive: true }); fs.appendFileSync(transcript, ${JSON.stringify(`${JSON.stringify(record)}\n`)}); } process.exit(129); });`,
      "process.stdout.write('ready\\n');",
      'setInterval(() => {}, 1000);',
      '',
    ].join('\n'), { mode: 0o755 });
    // A generous kill grace: the child writes the transcript from its SIGHUP handler, and on a loaded machine the default 2 s can expire
    // first, which is a real SIGKILL and so a legitimately clean start — not what this test is about.
    const x = await setup({ tm: { binary: () => ({ path: file, version: null, source: 'custom' }), killGraceMs: 10_000 } });
    const { terminalId } = await x.tm.open(x.conv.id, claudeKind);
    await waitFor(() => dataOf(x, terminalId).includes('ready'), 'ready');
    expect(fs.existsSync(transcript)).toBe(false);
    await x.tm.switchAccount(terminalId, 'acc-ops');
    expect(x.factory.calls[1].args).toEqual(['--resume', transcript, '--fork-session', '--session-id', id(2), '--model', MODEL, '--permission-mode', 'default', ...SETTINGS_ARG]);
    expect(x.store.getConversation(x.conv.id)!.segments[1]).toMatchObject({ handoffMode: 'full_history', forkedFromSegmentId: x.store.getConversation(x.conv.id)!.segments[0].id });
    await x.tm.close(terminalId);
  });

  it('close during a switch: the switch rejects, no new pty, the source segment stays open, one terminal.exit, locks and slot free', async () => {
    const x = await setup({ tm: { binary: stubbornBinary(), killGraceMs: 150 } });
    const { terminalId } = await x.tm.open(x.conv.id, claudeKind);
    await waitFor(() => dataOf(x, terminalId).includes('stubborn ready'), 'ready');
    const settled = x.tm.switchAccount(terminalId, 'acc-ops').then(() => 'switched', (e: unknown) => String(e));
    await waitFor(() => x.factory.calls[0].pty.signals.length > 0, 'SIGHUP of the switch');
    await x.tm.close(terminalId);
    expect(await settled).toMatch(/closed/);
    expect(x.factory.calls).toHaveLength(1);
    expect(x.factory.calls[0].pty.signals).toEqual(['SIGHUP', 'SIGKILL']);
    expect(exitsOf(x, terminalId)).toEqual([{ type: 'terminal.exit', terminalId, exitCode: null }]);
    expect(x.lock.holder(id(1))).toBeUndefined();
    expect(x.lock.holder(id(2))).toBeUndefined();
    expect(x.tm.claudeTerminalFor(x.conv.id)).toBeUndefined();
    const segments = x.store.getConversation(x.conv.id)!.segments;
    expect(segments).toHaveLength(1);
    expect(segments[0].endedAt).toBeUndefined();
    const again = await x.tm.open(x.conv.id, claudeKind);   // the slot is free
    await x.tm.close(again.terminalId);
    await sleep(50);
    expect(exitsOf(x, terminalId)).toHaveLength(1);
  });

  it('close stops waiting after SIGKILL when the pty never reports an exit: one terminal.exit (null)', async () => {
    const signals: string[] = [];
    const spawn: PtySpawn = () => ({
      pid: 2 ** 22 + 7, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), write() {}, resize() {},
      kill: (s) => void signals.push(s ?? 'SIGHUP'),
    });
    const x = await setup({ tm: { spawn, killGraceMs: 30 } });
    const { terminalId } = await x.tm.open(x.conv.id);
    await Promise.all([x.tm.close(terminalId), x.tm.close(terminalId)]);
    expect(signals).toEqual(['SIGHUP', 'SIGKILL']);
    expect(exitsOf(x, terminalId)).toEqual([{ type: 'terminal.exit', terminalId, exitCode: null }]);
    expect(x.tm.info(terminalId)).toBeUndefined();
  });

  it('never loads node-pty at runtime when a spawn is injected, nor when the default is merely configured', async () => {
    const req = createRequire(import.meta.url);
    const loaded = () => Object.keys(req.cache).filter((k) => k.includes(`${path.sep}node-pty${path.sep}`));
    const bare = new TerminalManager({
      sessions: {} as SessionManager, store: {} as ConversationStore, accounts: () => [], baseEnv: () => ({}),
      binary: () => ({ path: '', version: null, source: 'bundled' }),
    });
    await bare.dispose();
    const x = await setup();
    const { terminalId } = await x.tm.open(x.conv.id);
    await x.tm.close(terminalId);
    expect(loaded()).toEqual([]);
  });
});

// A command typed in for the owner (terminal.open initialInput; DESIGN §6.1 "Run it in a terminal"): typed once the shell's line editor
// asks for a line — for zsh and fish only then, never on a timer into whatever else reads the tty —, never with a newline, and never at all
// when it holds a control character; terminal.typedIn says which happened.
describe('TerminalManager initialInput: a command typed in, never run', () => {
  const ZSH = { SHELL: '/bin/zsh' };
  const typedInOf = (x: Harness, terminalId: string) =>
    x.events.filter((e): e is Extract<MuxEvent, { type: 'terminal.typedIn' }> => e.type === 'terminal.typedIn' && e.terminalId === terminalId);
  const flushed = () => new Promise<void>((r) => setImmediate(r));   // events before open() resolved go out right after it
  /** A pty whose output the test plays, recording every write and spawn. */
  function scriptedPty() {
    const writes: string[] = [];
    let spawned = 0;
    let emit: ((data: string) => void) | undefined;
    const spawn: PtySpawn = () => {
      spawned++;
      return {
        pid: 2 ** 22 + 11, onData: (cb) => ((emit = cb), { dispose() {} }), onExit: () => ({ dispose() {} }),
        write: (d) => void writes.push(d), resize() {}, kill() {},
      };
    };
    return { spawn, writes, spawned: () => spawned, output: (d: string) => emit?.(d) };
  }

  it("types it once zsh's line editor turns bracketed paste on, says so after that output, and never writes a newline", async () => {
    const pty = scriptedPty();
    const x = await setup({ tm: { spawn: pty.spawn, killGraceMs: 30 }, env: ZSH });
    const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: 'npm run dev -- --port 5173' });
    pty.output('Last login: Thu Oct  8 09:00:00 on ttys001\r\n');
    pty.output('harbor % ');
    expect(pty.writes).toEqual([]);   // not before the line editor reads a line
    pty.output('\x1b[?2004h');
    expect(pty.writes).toEqual(['npm run dev -- --port 5173']);
    await flushed();
    expect(typedInOf(x, terminalId)).toEqual([{ type: 'terminal.typedIn', terminalId, typed: true }]);
    const order = x.events.filter((e) => 'terminalId' in e && e.terminalId === terminalId).map((e) => e.type);
    expect(order.at(-1)).toBe('terminal.typedIn');   // after the output that showed the prompt
    expect(dataOf(x, terminalId)).toContain('\x1b[?2004h');
    pty.output('\x1b[?2004l\r\n\x1b[?2004h');   // a later line: nothing typed again
    expect(pty.writes).toEqual(['npm run dev -- --port 5173']);
    expect(pty.writes.join('')).not.toMatch(/[\r\n]/);
    // What the owner types afterwards goes through as usual: ↵ is theirs to press.
    x.tm.write(terminalId, '\r');
    expect(pty.writes).toEqual(['npm run dev -- --port 5173', '\r']);
  });

  it('sees the readiness sequence split across two chunks', async () => {
    const pty = scriptedPty();
    const x = await setup({ tm: { spawn: pty.spawn, killGraceMs: 30 }, env: ZSH });
    await x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: 'npm run dev' });
    pty.output('harbor % \x1b[?20');
    expect(pty.writes).toEqual([]);
    pty.output('04h');
    expect(pty.writes).toEqual(['npm run dev']);
  });

  it("never types into zsh on a timer: an rc file's single-key prompt gets nothing, and after INITIAL_INPUT_WAIT_MS main gives up", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pty = scriptedPty();
      const x = await setup({ tm: { spawn: pty.spawn, killGraceMs: 30 }, env: ZSH });
      const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: 'yarn dev' });
      // oh-my-zsh's update check reads one key (`read -r -k 1`) during .zshrc: zle has not started, so no ESC[?2004h.
      pty.output('[oh-my-zsh] Would you like to update? [Y/n] ');
      await vi.advanceTimersByTimeAsync(INITIAL_INPUT_WAIT_MS - 1);
      expect(pty.writes).toEqual([]);   // its 'y' would have answered yes
      expect(typedInOf(x, terminalId)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(typedInOf(x, terminalId)).toEqual([{ type: 'terminal.typedIn', terminalId, typed: false }]);
      pty.output('\r\nharbor % \x1b[?2004h');   // answered at last: too late, nothing is typed
      expect(pty.writes).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('types it into zsh once the owner answered an rc prompt and its line editor started, within INITIAL_INPUT_WAIT_MS', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pty = scriptedPty();
      const x = await setup({ tm: { spawn: pty.spawn, killGraceMs: 30 }, env: ZSH });
      const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: 'yarn dev' });
      pty.output('[oh-my-zsh] Would you like to update? [Y/n] ');
      await vi.advanceTimersByTimeAsync(10_000);
      x.tm.write(terminalId, 'n');   // the owner's own answer
      pty.output('n\r\nharbor % \x1b[?2004h');
      expect(pty.writes).toEqual(['n', 'yarn dev']);
      await vi.advanceTimersByTimeAsync(INITIAL_INPUT_WAIT_MS);
      expect(pty.writes).toEqual(['n', 'yarn dev']);
      expect(typedInOf(x, terminalId).map((e) => e.typed)).toEqual([true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('types it into a shell that may never say it is ready (bash 3.2) once its output has been quiet, and not into one that closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pty = scriptedPty();
      const x = await setup({ tm: { spawn: pty.spawn, killGraceMs: 30 }, env: { SHELL: '/bin/bash' } });
      const { terminalId } = await x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: 'npm run dev' });
      await vi.advanceTimersByTimeAsync(INITIAL_INPUT_QUIET_MS * 3);
      expect(pty.writes).toEqual([]);   // no output yet: not a prompt
      pty.output('The default interactive shell is now zsh.\r\n');
      await vi.advanceTimersByTimeAsync(INITIAL_INPUT_QUIET_MS - 1);
      pty.output('bash-3.2$ ');   // more output: the quiet starts again
      await vi.advanceTimersByTimeAsync(INITIAL_INPUT_QUIET_MS - 1);
      expect(pty.writes).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(pty.writes).toEqual(['npm run dev']);
      expect(typedInOf(x, terminalId).map((e) => e.typed)).toEqual([true]);
      // bash 5.1+ says it is ready: at once.
      const modern = scriptedPty();
      const m = await setup({ tm: { spawn: modern.spawn, killGraceMs: 30 }, env: { SHELL: '/opt/homebrew/bin/bash' } });
      await m.tm.open(m.conv.id, { cols: 80, rows: 24, initialInput: 'npm run dev' });
      modern.output('bash-5.2$ \x1b[?2004h');
      expect(modern.writes).toEqual(['npm run dev']);

      const closed = scriptedPty();
      const y = await setup({ tm: { spawn: closed.spawn, killGraceMs: 30 }, env: { SHELL: '/bin/bash' } });
      const { terminalId: closedId } = await y.tm.open(y.conv.id, { cols: 80, rows: 24, initialInput: 'npm run dev' });
      closed.output('bash-3.2$ ');
      const closing = y.tm.close(closedId);
      await vi.advanceTimersByTimeAsync(INITIAL_INPUT_WAIT_MS * 2);
      await closing;
      expect(closed.writes).toEqual([]);
      expect(typedInOf(y, closedId)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a command holding a line break or any other control character before anything starts or is written', async () => {
    const pty = scriptedPty();
    const x = await setup({ tm: { spawn: pty.spawn, killGraceMs: 30 } });
    for (const bad of ['npm run dev\n', 'npm run dev\r', 'rm -rf build\nnpm run dev', 'npm\trun', '\x1b[200~npm run dev\x1b[201~', 'npm run dev\x03', 'npm\u2028run', 'npm\u202erun']) {
      await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: bad }), JSON.stringify(bad)).rejects.toThrow("won't type it into a terminal");
    }
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: 'x'.repeat(1_001) })).rejects.toThrow('too long');
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: 42 as unknown as string })).rejects.toThrow('must be text');
    await expect(x.tm.open(x.conv.id, { cols: 80, rows: 24, kind: 'claude', initialInput: 'npm run dev' })).rejects.toThrow('Only a shell');
    expect(pty.spawned()).toBe(0);
    expect(pty.writes).toEqual([]);
    // '' is no input: a plain shell.
    await x.tm.open(x.conv.id, { cols: 80, rows: 24, initialInput: '' });
    pty.output('\x1b[?2004h');
    expect(pty.spawned()).toBe(1);
    expect(pty.writes).toEqual([]);
  });
});

describe('TerminalManager and Grok accounts (§5.9, ARCHITECTURE §2e): a shell, but no Claude TUI and no fork onto one', () => {
  // Short: a temp HOME's real path is long already, and <GROK_HOME>/leader.sock must stay under 104 bytes (TF 10.2).
  const grokDir = () => path.join(home, '.gk');
  const GROK_ID = 'acc-grok';
  const withGrok = (): Account[] => [
    ...accounts(),
    account({ id: GROK_ID, alias: 'grok-team', configDir: grokDir(), provider: 'grok' }),
    account({ id: 'acc-grok-default', alias: 'grok', configDir: null, provider: 'grok' }),
  ];
  const grokBait = { GROK_HOME: '/Users/alex/.grok-leak', XAI_API_KEY: 'fake-not-a-key', GROVE_AUTH_TOKEN: 'fake', CODEX_HOME: '/Users/alex/.codex',
    OTEL_EXPORTER_OTLP_HEADERS: 'authorization=fake' };
  const grokSegment = (sid: string, accountId: string) => ({
    provider: 'grok' as const, accountId, configDir: grokDir(), claudeSessionId: sid, grokCwd: harbor, startedAt: 1,
    transcriptPath: path.join(grokDir(), 'sessions', encodeURIComponent(harbor), sid, 'updates.jsonl'),
  });

  it("buildTerminalEnv: a Grok account's shell gets GROK_HOME (non-default only) instead of CLAUDE_CONFIG_DIR, and none of the ACP child's keys", () => {
    const base = { ...baseEnv(grokBait), HOME: home };
    const team = buildTerminalEnv(base, { configDir: grokDir(), provider: 'grok' }, 'c1');
    expect(team.GROK_HOME).toBe(grokDir());
    const dflt = buildTerminalEnv(base, { configDir: null, provider: 'grok' }, 'c1');
    expect(dflt).not.toHaveProperty('GROK_HOME');   // ~/.grok: unset, and the inherited one is dropped
    for (const env of [team, dflt]) {
      for (const key of ['CLAUDE_CONFIG_DIR', 'XAI_API_KEY', 'GROVE_AUTH_TOKEN', 'CODEX_HOME', 'GROK_DISABLE_AUTOUPDATER', ...GROK_COMPAT_OFF, ...BAIT_KEYS]) {
        expect(env, key).not.toHaveProperty(key);
      }
      expect(env.OTEL_EXPORTER_OTLP_HEADERS).toBe('authorization=fake');   // the owner's shell keeps its own telemetry settings
      expect(env).toMatchObject({ TERM: 'xterm-256color', COLORTERM: 'truecolor', MUXCODE_SESSION_ID: 'c1' });
    }
    // The same shell for a Claude account, with the bait gone too.
    const claude = buildTerminalEnv(base, { configDir: workDir }, 'c1');
    expect(claude.CLAUDE_CONFIG_DIR).toBe(workDir);
    for (const key of ['GROK_HOME', 'XAI_API_KEY', 'GROVE_AUTH_TOKEN', 'CODEX_HOME']) expect(claude, key).not.toHaveProperty(key);
    expect({ ...claude, CLAUDE_CONFIG_DIR: undefined }).toEqual({ ...team, GROK_HOME: undefined });
    // An invalid home is refused before anything opens.
    expect(() => buildTerminalEnv(base, { configDir: path.join(home, '.grok'), provider: 'grok' }, 'c1')).toThrow(/configDir null/);
  });

  it('a shell on a Grok account opens with its GROK_HOME', async () => {
    const x = await setup({ accountId: GROK_ID, env: grokBait, tm: { accounts: withGrok } });
    const { terminalId } = await x.tm.open(x.conv.id);
    const call = x.factory.calls[0];
    expect(call.env.GROK_HOME).toBe(grokDir());
    expect(call.env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(call.env).not.toHaveProperty('XAI_API_KEY');
    expect(x.release).not.toHaveBeenCalled();
    await x.tm.close(terminalId);
  });

  it('claude kind: a Grok account, or a session whose latest segment is Grok, is refused before the chat is released; nothing spawns', async () => {
    const onAccount = await setup({ accountId: GROK_ID, tm: { accounts: withGrok } });
    await expect(onAccount.tm.open(onAccount.conv.id, claudeKind)).rejects.toThrow(GROK_NO_TERMINAL);
    const onSegment = await setup({ tm: { accounts: withGrok } });
    onSegment.store.appendSegment(onSegment.conv.id, grokSegment(id(77), GROK_ID));
    await expect(onSegment.tm.open(onSegment.conv.id, claudeKind)).rejects.toThrow(GROK_NO_TERMINAL);
    for (const r of [onAccount, onSegment]) {
      expect(r.release).not.toHaveBeenCalled();   // a Grok chat would keep running
      expect(r.factory.calls).toHaveLength(0);
      expect(r.tm.claudeTerminalFor(r.conv.id)).toBeUndefined();
      expect(r.lock.holder(id(77))).toBeUndefined();
    }
    expect(onAccount.store.getConversation(onAccount.conv.id)!.segments).toEqual([]);
    expect(onSegment.store.getConversation(onSegment.conv.id)!.segments).toHaveLength(1);
  });

  it('switchAccount refuses a Grok target before the TUI stops: the TUI keeps running on its account', async () => {
    const x = await setup({ tm: { accounts: withGrok, settings: () => ({ confirmCrossOrgSwitch: false }) as AppSettings } });
    const { terminalId } = await x.tm.open(x.conv.id, claudeKind);
    x.tm.write(terminalId, 'the codeword is lighthouse\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: the codeword is lighthouse'), 'first reply');
    for (const target of [GROK_ID, 'acc-grok-default']) {
      await expect(x.tm.switchAccount(terminalId, target, { acknowledgeCrossOrg: true })).rejects.toThrow(/Only a Claude account can continue/);
    }
    await sleep(60);
    expect(x.factory.calls).toHaveLength(1);
    expect(x.factory.calls[0].pty.signals).toEqual([]);
    expect(isGone(x, 0)).toBe(false);
    expect(exitsOf(x, terminalId)).toEqual([]);
    expect(x.tm.info(terminalId)).toMatchObject({ kind: 'claude', accountId: 'acc-claude' });
    expect(x.store.getConversation(x.conv.id)!.segments).toHaveLength(1);
    expect(x.store.latestSegment(x.conv.id)!.endReason).toBeUndefined();
    x.tm.write(terminalId, 'still here?\n');
    await waitFor(() => dataOf(x, terminalId).includes('Echo: still here?'), 'the TUI still answers');
    await x.tm.close(terminalId);
  });
});
