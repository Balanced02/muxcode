// Codex chat in SessionManager against fake-codex (TF §13): create, the first send, a card, model and effort with no restart, resume,
// a thread another client holds, the limit, and a handoff each way. Temp homes only.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, LiveSessionState, PermissionRequest } from '@shared/models';
import { CODEX_SESSIONS_UNAVAILABLE, CODEX_THREAD_BUSY, featureUnavailableReason } from '@shared/providers';
import { isCodexTranscriptPath } from '../../../src/main/codex/paths';
import { migrateConversationsFile } from '../../../src/main/sessions/ConversationStore';
import { readerFor } from '../../../src/main/sessions/segmentReaders';
import { FAKE_GROK_BIN } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

const FAKE_CODEX_BIN = path.join(path.dirname(FAKE_GROK_BIN), 'fake-codex.mjs');

let H: Harness;
let codex: Account;
let log: string;
let wire: string;

const codexAccount = (patch: Partial<Account> = {}): Account => ({
  id: 'acc-codex', alias: 'codex', color: '#6E6E6E', configDir: null, origins: [{ kind: 'default' }], appOwned: false,
  identity: {}, kind: 'personal', status: 'ready', provider: 'codex', tierWeight: 1, addedAt: 0, monogram: 'CX',
  flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
  ...patch,
});

beforeEach(async () => {
  H = await makeHarness();
  codex = codexAccount();
  H.accounts.push(codex);
  H.codexBinary = { path: FAKE_CODEX_BIN, version: '0.166.0', source: 'env' };
  log = H.h.path('codex.log');
  wire = H.h.path('codex-wire.log');
  Object.assign(H.extraEnv, { FAKE_CODEX_LOG: log, FAKE_CODEX_WIRE_LOG: wire, OPENAI_API_KEY: 'bait-not-a-key' });
});
afterEach(async () => {
  await H.cleanup();
});

const readJsonl = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const starts = () => readJsonl(log).filter((l) => l.event === 'start');
const sent = () => readJsonl(wire);
const sentOf = (method: string) => sent().filter((m) => m.method === method);
const settled = (s: LiveSessionState) => s.phase === 'idle' || s.phase === 'error';

async function session(o: { model?: string; effort?: 'low' | 'medium' | 'high' | null; permissionMode?: 'default' | 'bypassPermissions' } = {}): Promise<string> {
  return (await H.sm.create(H.project.id, { accountId: codex.id, ...o })).id;
}
async function sendAndSettle(id: string, text: string, turns = 1): Promise<LiveSessionState> {
  await H.sm.send(id, text);
  return H.waitFor(() => {
    const s = H.state(id);
    return s && settled(s) && H.items(id).filter((i) => i.kind === 'turn_result').length >= turns ? s : undefined;
  }, `the turn "${text}"`);
}

describe('create and send', () => {
  it('stores the model and effort on agentSettings.codex, nothing on the Claude fields, and starts nothing yet', async () => {
    const id = await session({ model: 'gpt-test-sol', effort: 'high' });
    const c = H.store.getConversation(id)!;
    expect(c.agentSettings).toEqual({ codex: { model: 'gpt-test-sol', effort: 'high' } });
    expect(c).not.toHaveProperty('model');
    expect(c.segments).toEqual([]);
    expect(starts()).toEqual([]);
  });

  it('without a resolved codex, create and send refuse', async () => {
    const id = await session();
    H.codexBinary = undefined;
    await expect(H.sm.create(H.project.id, { accountId: codex.id })).rejects.toThrow(CODEX_SESSIONS_UNAVAILABLE);
    await expect(H.sm.send(id, 'hi')).rejects.toThrow(CODEX_SESSIONS_UNAVAILABLE);
  });

  it('the first send is app-server in the exact cwd, tagged codex, its transcript in MuxCode data and none in the home', async () => {
    const id = await session();
    const s = await sendAndSettle(id, 'hello codex');
    expect(starts()[0]).toMatchObject({ argv: ['app-server'], env: { hasOpenaiKey: false } });
    expect(sentOf('thread/start')[0].params).toMatchObject({ cwd: H.repo, approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
    const seg = H.store.getConversation(id)!.segments[0]!;
    expect(seg).toMatchObject({ provider: 'codex', codexCwd: H.repo, configDir: null });
    expect(isCodexTranscriptPath(seg.transcriptPath)).toBe(true);
    expect(seg.transcriptPath.startsWith(path.join(H.userData, 'codex-sessions') + path.sep)).toBe(true);
    expect(fs.readFileSync(seg.transcriptPath, 'utf8')).toContain('hello codex');
    expect(fs.existsSync(path.join(H.home, '.codex'))).toBe(false);
    expect(s).toMatchObject({ phase: 'idle', provider: 'codex', accountId: codex.id });
    expect(H.items(id).find((i) => i.kind === 'assistant_text')).toMatchObject({ text: 'pong' });
  });

  it('a refused command never starts codex, and ultracode is refused', async () => {
    const id = await session();
    await expect(H.sm.send(id, '/approvals never')).rejects.toThrow(/\/approvals/);
    expect(starts()).toEqual([]);
    await expect(H.sm.setUltracode(id, true)).rejects.toThrow(featureUnavailableReason('ultracode', 'codex')!);
  });

  it('a signed-out home opens no thread and says so', async () => {
    H.extraEnv.FAKE_CODEX_SIGNED_OUT = '1';
    const id = await session();
    await H.sm.send(id, 'hi').catch(() => undefined);
    await H.waitFor(() => (H.state(id)?.phase === 'error' ? true : undefined), 'the error');
    expect(sentOf('thread/start')).toEqual([]);
    expect(H.store.getConversation(id)!.segments).toEqual([]);
  });
});

describe('controls', () => {
  it('a model and an effort change ride on the next turn: one process, no restart (TF 13.8)', async () => {
    const id = await session();
    await sendAndSettle(id, 'one');
    await H.sm.setModel(id, 'gpt-test-luna');
    await H.sm.setEffort(id, 'medium');
    expect(H.store.getConversation(id)!.agentSettings?.codex).toEqual({ model: 'gpt-test-luna', effort: 'medium' });
    await sendAndSettle(id, 'two', 2);
    expect(sentOf('turn/start')[1].params).toMatchObject({ model: 'gpt-test-luna', effort: 'medium' });
    expect(starts()).toHaveLength(1);
  });

  it('refuses a model or a level the account does not offer', async () => {
    const id = await session();
    await sendAndSettle(id, 'one');
    await expect(H.sm.setModel(id, 'gpt-none')).rejects.toThrow(/doesn't offer gpt-none/);
    await expect(H.sm.setEffort(id, 'max')).rejects.toThrow(/offers low, high effort/);
  });

  it('a card waits for an answer and Allow once lets the turn finish', async () => {
    H.extraEnv.FAKE_CODEX_TURN = 'approve';
    const id = await session();
    await H.sm.send(id, 'make it');
    const card = await H.waitFor(() => H.state(id)?.pendingPermissions?.[0] as PermissionRequest | undefined, 'the card');
    expect(card.toolName).toBe('mkdir out');
    await H.sm.respondPermission(id, card.requestId, { behavior: 'allow' });
    const edit = await H.waitFor(() => {
      const p = H.state(id)?.pendingPermissions?.[0] as PermissionRequest | undefined;
      return p && p.requestId !== card.requestId ? p : undefined;
    }, 'the edit card');
    await H.sm.respondPermission(id, edit.requestId, { behavior: 'deny', message: 'no' });
    await H.waitFor(() => (H.items(id).some((i) => i.kind === 'turn_result') ? true : undefined), 'the turn end');
  });
});

describe('resume', () => {
  it('reopens the same thread after a stop, and shows the history once', async () => {
    const id = await session();
    await sendAndSettle(id, 'one');
    const sid = H.store.getConversation(id)!.segments[0]!.claudeSessionId;
    await H.sm.stop(id);
    await sendAndSettle(id, 'two', 2);
    expect(sentOf('thread/resume')[0].params).toMatchObject({ threadId: sid, cwd: H.repo });
    expect(sentOf('thread/start')).toHaveLength(1);
    expect(H.store.getConversation(id)!.segments).toHaveLength(1);
    expect(H.items(id).filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text)).toEqual(['one', 'two']);
  });

  it('a thread another client holds is said plainly, and no new thread opens over it (TF 13.7)', async () => {
    const id = await session();
    await sendAndSettle(id, 'one');
    await H.sm.stop(id);
    H.extraEnv.FAKE_CODEX_BUSY = '1';
    await H.sm.send(id, 'two').catch(() => undefined);
    const s = await H.waitFor(() => (H.state(id)?.phase === 'error' ? H.state(id) : undefined), 'the refusal');
    expect(s!.lastError).toContain(CODEX_THREAD_BUSY);
    expect(sentOf('thread/start')).toHaveLength(1);
  });
});

describe('a reload', () => {
  it('keeps the segment, the settings and the history through a store round trip', async () => {
    const id = await session({ model: 'gpt-test-sol' });
    await sendAndSettle(id, 'one');
    const raw = JSON.parse(JSON.stringify({ version: 1, conversations: [H.store.getConversation(id)] }));
    const back = migrateConversationsFile(raw).conversations[0]!;
    expect(back.segments).toHaveLength(1);
    expect(back.segments[0]).toMatchObject({ provider: 'codex', codexCwd: H.repo });
    expect(back.agentSettings?.codex).toEqual({ model: 'gpt-test-sol' });
    const { items } = await readerFor(back.segments[0]!).items(back.segments[0]!, new Set(), {});
    expect(items.map((i) => i.kind)).toEqual(['user', 'assistant_text', 'turn_result']);
  });
});

describe('limits and handoffs', () => {
  it('a usage limit limits the session on its account', async () => {
    H.extraEnv.FAKE_CODEX_TURN = 'limit';
    const id = await session();
    await H.sm.send(id, 'one');
    await H.waitFor(() => (H.state(id)?.limit?.accountId === codex.id ? true : undefined), 'the limit');
    expect(H.state(id)!.limit).toMatchObject({ kind: 'seven_day', scope: 'account' });
  });

  it('Claude → Codex: full history is refused; a clean start opens a new thread and acknowledges OpenAI', async () => {
    const id = (await H.sm.create(H.project.id, { accountId: H.accounts[0]!.id })).id;
    await H.sm.send(id, 'hello');
    await H.waitFor(() => (settledClaude(id) ? true : undefined), 'the Claude turn');
    await expect(H.sm.continueOn(id, codex.id, { mode: 'full_history', acknowledgeCrossOrg: true })).rejects.toThrow(/Codex account/);
    await expect(H.sm.continueOn(id, codex.id, { mode: 'clean' })).rejects.toThrow(/OpenAI/);
    await H.sm.continueOn(id, codex.id, { mode: 'clean', acknowledgeCrossOrg: true, message: 'carry on' });
    await H.waitFor(() => (sentOf('turn/start').length === 1 ? true : undefined), 'the first Codex turn');
    expect(H.store.getConversation(id)!.segments.at(-1)).toMatchObject({ provider: 'codex', handoffMode: 'clean' });
  });

  it('Codex → Claude: a clean start stops codex and runs Claude', async () => {
    const id = await session();
    await sendAndSettle(id, 'one');
    await H.sm.continueOn(id, H.accounts[0]!.id, { mode: 'clean', acknowledgeCrossOrg: true });
    const seg = H.store.getConversation(id)!.segments.at(-1)!;
    expect(seg.provider).toBeUndefined();
    expect(H.state(id)?.provider).toBeUndefined();
  });
});

function settledClaude(id: string): boolean {
  const s = H.state(id);
  return !!s && settled(s) && H.items(id).some((i) => i.kind === 'turn_result');
}
