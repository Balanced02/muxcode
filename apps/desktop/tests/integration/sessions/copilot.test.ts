// Copilot chat in SessionManager against fake-copilot: create, the first send, images, a refused command, permissions,
// a model restart, and a resume that must not fall through to session/new. Temp homes only.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account, LiveSessionState, PermissionRequest } from '@shared/models';
import { COPILOT_SESSIONS_UNAVAILABLE, featureUnavailableReason } from '@shared/providers';
import { COPILOT_RESUME_UNAVAILABLE } from '../../../src/main/copilot/CopilotDriver';
import { isCopilotTranscriptPath } from '../../../src/main/copilot/paths';
import { FAKE_GROK_BIN } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

const FAKE_COPILOT_BIN = path.join(path.dirname(FAKE_GROK_BIN), 'fake-copilot.mjs');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let H: Harness;
let copilot: Account;
let log: string;
let wire: string;

function copilotAccount(patch: Partial<Account> = {}): Account {
  return {
    id: 'acc-copilot', alias: 'copilot', color: '#6E6E6E', configDir: null, origins: [{ kind: 'default' }], appOwned: false,
    identity: {}, kind: 'personal', status: 'ready', provider: 'copilot', tierWeight: 1, addedAt: 0, monogram: 'CP',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    ...patch,
  };
}

beforeEach(async () => {
  H = await makeHarness();
  copilot = copilotAccount();
  H.accounts.push(copilot);
  H.copilotBinary = { path: FAKE_COPILOT_BIN, version: '1.0.0', source: 'env' };
  log = H.h.path('copilot.log');
  wire = H.h.path('copilot-wire.log');
  Object.assign(H.extraEnv, {
    FAKE_COPILOT_LOG: log, FAKE_COPILOT_WIRE_LOG: wire, FAKE_COPILOT_RECORD_ENV: '1',
    GH_TOKEN: 'bait-not-a-token', GITHUB_TOKEN: 'bait-not-a-token', COPILOT_GITHUB_TOKEN: 'bait-not-a-token',
  });
});

afterEach(async () => {
  await H.cleanup();
});

const readJsonl = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const starts = () => readJsonl(log).filter((l) => l.event === 'start');
const sent = () => readJsonl(wire);
const state = (id: string) => H.state(id)!;
const settled = (s: LiveSessionState) => s.phase === 'idle' || s.phase === 'error';

async function session(o: { model?: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null; permissionMode?: 'default' | 'bypassPermissions' } = {}): Promise<string> {
  const c = await H.sm.create(H.project.id, { accountId: copilot.id, ...o });
  return c.id;
}

async function sendAndSettle(id: string, text: string): Promise<LiveSessionState> {
  await H.sm.send(id, text);
  return H.waitFor(() => {
    const s = H.state(id);
    return s && settled(s) && H.items(id).some((i) => i.kind === 'turn_result') ? s : undefined;
  }, `the turn "${text}"`);
}

describe('create and send', () => {
  it('stores the model and effort on agentSettings.copilot, including max when the catalog is empty', async () => {
    const id = await session({ model: 'gpt-5', effort: 'max' });
    const c = H.store.getConversation(id)!;
    expect(c.agentSettings).toEqual({ copilot: { model: 'gpt-5', effort: 'max' } });
    expect(c).not.toHaveProperty('model');
    expect(c).not.toHaveProperty('effort');
    expect(c.segments).toEqual([]);
    expect(starts()).toEqual([]);
  });

  it('without a resolved copilot, create and send refuse; a binary that was not found uses its warning', async () => {
    const id = await session();
    H.copilotBinary = undefined;
    await expect(H.sm.create(H.project.id, { accountId: copilot.id })).rejects.toThrow(COPILOT_SESSIONS_UNAVAILABLE);
    await expect(H.sm.send(id, 'hello')).rejects.toThrow(COPILOT_SESSIONS_UNAVAILABLE);
    H.copilotBinary = { path: '', version: null, source: 'system', warning: 'No copilot was found on the login-shell PATH.' };
    await expect(H.sm.send(id, 'hello')).rejects.toThrow('No copilot was found on the login-shell PATH.');
    expect(starts()).toEqual([]);
  });

  it('the first send is --acp --stdio in the exact cwd, with no _meta and no GitHub token', async () => {
    const id = await session({ effort: null });
    const s = await sendAndSettle(id, 'hello copilot');
    expect(starts()[0]).toMatchObject({
      argv: ['--acp', '--stdio'], cwd: H.repo,
      env: { hasGhToken: false, hasGithubToken: false, copilotHome: null, copilotPrefixed: [] },
    });
    const open = sent().find((m) => m.method === 'session/new');
    expect(open.params).toEqual({ cwd: H.repo, mcpServers: [] });
    expect(sent().find((m) => m.method === 'initialize').params).toEqual({ protocolVersion: 1, clientCapabilities: {} });
    const seg = H.store.getConversation(id)!.segments[0]!;
    expect(seg.provider).toBe('copilot');
    expect(seg.copilotCwd).toBe(H.repo);
    expect(seg.configDir).toBeNull();
    expect(isCopilotTranscriptPath(seg.transcriptPath)).toBe(true);
    // In MuxCode's own data; nothing is written into the Copilot home.
    expect(seg.transcriptPath.startsWith(path.join(H.userData, 'copilot-sessions') + path.sep)).toBe(true);
    expect(fs.existsSync(path.join(H.home, '.copilot', 'muxcode-sessions'))).toBe(false);
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    expect(fs.readFileSync(seg.transcriptPath, 'utf8')).toContain('hello copilot');
    expect(s).toMatchObject({ phase: 'idle', provider: 'copilot', accountId: copilot.id });
    expect(H.items(id).some((i) => i.kind === 'assistant_text' && i.text === 'echo: hello copilot')).toBe(true);
    expect(fs.existsSync(path.join(H.home, '.copilot', 'config.json'))).toBe(false);
    const menu = await H.sm.slashCommands(id);
    expect(menu.map((c) => c.name)).toContain('compact');
    expect(menu.map((c) => c.name)).not.toContain('login');
    expect(menu.map((c) => c.name)).not.toContain('allow-all');
  });

  it('an image mention goes out as an image block and a missing one is refused before the turn', async () => {
    fs.writeFileSync(path.join(H.repo, 'shot.png'), PNG);
    const id = await session({ effort: null });
    await sendAndSettle(id, 'see @shot.png');
    const prompt = sent().filter((m) => m.method === 'session/prompt').at(-1).params.prompt;
    expect(prompt[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const seg = H.store.getConversation(id)!.segments[0]!;
    expect(fs.readFileSync(seg.transcriptPath, 'utf8')).not.toContain(prompt[1].data);
    await expect(H.sm.send(id, 'see @missing.png')).rejects.toThrow(/Couldn't attach missing.png/);
  });

  it('a refused slash command never starts copilot, and ultracode is refused', async () => {
    const id = await session({ effort: null });
    await expect(H.sm.send(id, '/login')).rejects.toThrow(/doesn't run \/login on Copilot sessions/);
    expect(starts()).toEqual([]);
    await expect(H.sm.setUltracode(id, true)).rejects.toThrow(featureUnavailableReason('ultracode', 'copilot'));
  });

  it('a catalog that lists levels refuses the rest; an empty catalog keeps max', async () => {
    H.accounts[H.accounts.length - 1] = copilotAccount({
      models: [{ value: 'gpt-5', supportedEffortLevels: ['low', 'medium'], isDefault: true }],
    });
    const id = await session({ model: 'gpt-5', effort: null });
    await expect(H.sm.setEffort(id, 'max')).rejects.toThrow("Copilot's gpt-5 offers low, medium effort, not max");
    expect(H.store.getConversation(id)!.agentSettings).toEqual({ copilot: { model: 'gpt-5' } });
  });
});

describe('permissions and restart', () => {
  it('the card offers the session option only, and Allow once lets the turn finish', async () => {
    H.extraEnv.FAKE_COPILOT_PERMISSION = '1';
    const id = await session({ effort: null });
    await H.sm.send(id, 'read the file');
    const card = await H.waitFor(() => state(id).pendingPermissions[0], 'a permission card') as PermissionRequest;
    expect(card.denyEndsTurn).toBeUndefined();
    expect(card.suggestions).toEqual([{ type: 'acpOption', optionId: 'allow-session', name: 'Allow for session', destination: 'session' }]);
    await expect(H.sm.respondPermission(id, card.requestId, {
      behavior: 'allow', updatedPermissions: [{ type: 'acpOption', optionId: 'allow-always', name: 'Always allow', destination: 'session' }],
    })).rejects.toThrow();
    expect(state(id).pendingPermissions).toHaveLength(1);
    await H.sm.respondPermission(id, card.requestId, { behavior: 'allow' });
    await H.waitFor(() => H.items(id).some((i) => i.kind === 'turn_result') && settled(state(id)), 'the turn');
  });

  it('changing the model restarts with --model and resumes the same session', async () => {
    const id = await session({ effort: null });
    await sendAndSettle(id, 'hello');
    const sid = H.store.getConversation(id)!.segments[0]!.claudeSessionId;
    await H.sm.setModel(id, 'gpt-5.4');
    await H.waitFor(() => starts().length >= 2, 'the restarted copilot');
    expect(starts()[1].argv).toEqual(['--acp', '--stdio', '--model', 'gpt-5.4']);
    const resume = sent().filter((m) => m.method === 'session/resume').at(-1);
    expect(resume.params.sessionId).toBe(sid);
    expect(resume.params.cwd).toBe(H.repo);
    expect(sent().filter((m) => m.method === 'session/new')).toHaveLength(1);
    expect(H.store.getConversation(id)!.agentSettings).toEqual({ copilot: { model: 'gpt-5.4' } });
  });

  it('a resume the CLI cannot do says so and does not open a new session', async () => {
    const id = await session({ effort: null });
    await sendAndSettle(id, 'hello');
    await H.sm.stop(id);
    H.extraEnv.FAKE_COPILOT_RESUME = 'missing';
    await expect(H.sm.send(id, 'again')).rejects.toThrow(COPILOT_RESUME_UNAVAILABLE);
    expect(state(id).lastError).toBe(COPILOT_RESUME_UNAVAILABLE);
    expect(sent().filter((m) => m.method === 'session/new')).toHaveLength(1);
    expect(sent().some((m) => m.method === 'session/load')).toBe(true);
  });
});
