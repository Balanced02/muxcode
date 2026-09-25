// conversations.saveAttachment through the real service graph (ARCHITECTURE §4, §5.10): the handler refuses an unknown session, writes
// into <MUXCODE_HOME>/.muxcode/attachments/<id>/ and nowhere else, and a removal that deletes the session's transcripts deletes its
// attachments too (a record-only removal keeps them, like the transcripts that mention them). A paired phone can never reach it.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MuxHandlers } from '@shared/ipc';
import { denyReason, ruleFor } from '@protocol/policy';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, writeDefaultProfile, type TempHome } from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const savedMuxHome = process.env.MUXCODE_HOME;

let h: TempHome;
let outside: string;
let gitFx: GitFixture;
let repo: string;
let s: Services;
let api: MuxHandlers;

function electron(): ElectronBindings {
  return {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  };
}

beforeEach(async () => {
  h = makeTempHome({ prefix: 'muxcode-attach-' });
  outside = makeTempDir('muxcode-attach-out-');
  const userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40 }) });
  gitFx = makeGitFixture('muxcode-attach-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
  s = await createServices({
    home: h.home, userData, user: 'alex', electron: electron(), keychain,
    baseEnv: { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1' },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5,
  });
  api = s.handlersFor('window-1');
});

afterEach(async () => {
  await s?.dispose();
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

async function newSession(): Promise<string> {
  const scan = await api.setup.scan();
  const def = scan.candidates.find((c) => c.configDir === null)!;
  const [personal] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
  await api.setup.completeOnboarding();
  const project = await api.projects.add(repo);
  return (await api.conversations.create(project.id, { accountId: personal!.id })).id;
}

describe('conversations.saveAttachment', () => {
  it('writes into <home>/.muxcode/attachments/<id>/ and returns the absolute path; unknown sessions are refused', async () => {
    const id = await newSession();
    const file = await api.conversations.saveAttachment(id, { name: 'diagram from the docs.png', type: 'image/png', data: PNG });
    expect(path.dirname(file)).toBe(path.join(h.home, '.muxcode', 'attachments', id));
    expect(path.basename(file)).toMatch(/^[0-9a-f]{16}-diagram-from-the-docs\.png$/);
    expect(new Uint8Array(fs.readFileSync(file))).toEqual(PNG);
    expect(await api.conversations.saveAttachment(id, { name: 'again.png', type: 'image/png', data: PNG })).toBe(file);   // same content

    await expect(api.conversations.saveAttachment('conv-nope', { name: 'a.png', type: 'image/png', data: PNG })).rejects.toThrow('Unknown session: conv-nope');
    await expect(api.conversations.saveAttachment('../../etc', { name: 'a.png', type: 'image/png', data: PNG })).rejects.toThrow('Unknown session');
    expect(fs.readdirSync(path.join(h.home, '.muxcode', 'attachments'))).toEqual([id]);
  });

  it('a removal that deletes the transcripts deletes the attachments; a record-only removal keeps them', async () => {
    const id = await newSession();
    const kept = await api.conversations.saveAttachment(id, { name: 'a.png', type: 'image/png', data: PNG });
    const project = s.store.getConversation(id)!.projectId;
    const other = (await api.conversations.create(project, { accountId: s.store.getConversation(id)!.initialAccountId! })).id;
    const gone = await api.conversations.saveAttachment(other, { name: 'b.png', type: 'image/png', data: PNG });

    await api.conversations.remove(id);
    expect(fs.existsSync(kept)).toBe(true);
    await api.conversations.remove(other, { transcripts: true });
    expect(fs.existsSync(path.dirname(gone))).toBe(false);
    expect(fs.existsSync(kept)).toBe(true);
  });

  it('is `never` for a paired phone (REMOTE.md §1.4): it writes onto the Mac\'s disk', () => {
    expect(ruleFor('conversations:saveAttachment').mode).toBe('never');
    expect(denyReason('conversations:saveAttachment')).toMatch(/only attached at the Mac/);
  });
});
