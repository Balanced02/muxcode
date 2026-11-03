import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Account } from '@shared/models';
import { SCAN_MAX_SESSIONS, TranscriptIndex, UNTITLED_SESSION } from '../../../../src/main/sessions/TranscriptIndex';
import { projectSlug } from '../../../../src/main/sessions/jsonl';
import { makeTempHome, writeLiveSession, writeTranscript, type TempHome } from '../../../fixtures/home.mjs';

const HARBOR = '/Users/alex/Projects/harbor';
const T0 = Date.UTC(2026, 8, 1, 12, 0, 0);

function account(id: string, configDir: string | null): Account {
  return {
    id, alias: id, color: '#D97757', configDir, origins: [], appOwned: false, identity: {}, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0, monogram: 'CL',
  };
}

let h: TempHome;
let personalDir: string;
let workDir: string;
let accounts: Account[];
let index: TranscriptIndex;

beforeEach(() => {
  h = makeTempHome();
  personalDir = h.path('.claude');
  workDir = h.path('.claude-work');
  accounts = [account('acc-claude', null), account('acc-claude-work', workDir)];
  index = new TranscriptIndex({ home: h.home, accounts: () => accounts });
});

afterEach(() => {
  vi.restoreAllMocks();
  h.cleanup();
});

describe('TranscriptIndex.scanProject', () => {
  it('finds sessions across profiles, subdirs and in-repo worktrees, filtered by recorded cwd, newest first', async () => {
    const a = writeTranscript(personalDir, {
      cwd: HARBOR, turns: [{ user: 'Plan the carer home screen', assistant: 'Plan ready.' }], gitBranch: 'main', entrypoint: 'cli', mtimeMs: T0,
    });
    const b = writeTranscript(workDir, {
      cwd: `${HARBOR}/packages/api`, turns: [{ user: 'Fix the API tests' }], aiTitle: 'API test fixes', gitBranch: 'feature/api', entrypoint: 'sdk-ts', mtimeMs: T0 + 2000,
    });
    const c = writeTranscript(workDir, {
      cwd: `${HARBOR}/.claude/worktrees/availability-sync`, turns: [{ user: 'Sync availability' }], customTitle: 'Availability sync', mtimeMs: T0 + 1000,
    });
    // Sibling-name false positive: slug "-Users-alex-Projects-harbor-web" starts with the harbor slug + '-'.
    writeTranscript(personalDir, { cwd: `${HARBOR}-web`, turns: [{ user: 'web work' }], mtimeMs: T0 + 5000 });
    // Slug collision in the exact slug dir: "/Users/alex/Projects.harbor" has the same slug as HARBOR.
    const collision = writeTranscript(personalDir, { cwd: '/Users/alex/Projects.harbor', turns: [{ user: 'other project' }], mtimeMs: T0 + 6000 });
    expect(path.dirname(collision.path)).toBe(path.dirname(a.path));
    // An unrelated project.
    writeTranscript(workDir, { cwd: '/Users/alex/Projects/tempo', turns: [{ user: 'tempo' }], mtimeMs: T0 + 7000 });

    const found = await index.scanProject(HARBOR);
    expect(found.map((s) => s.sessionId)).toEqual([b.sessionId, c.sessionId, a.sessionId]);

    expect(found[0]).toEqual({
      configDir: workDir, accountId: 'acc-claude-work', sessionId: b.sessionId, transcriptPath: b.path, cwd: `${HARBOR}/packages/api`,
      title: 'API test fixes', firstPrompt: 'Fix the API tests', gitBranch: 'feature/api', lastModified: T0 + 2000,
      sizeBytes: fs.statSync(b.path).size, entrypoint: 'sdk-ts',
    });
    expect(found[1]).toMatchObject({ configDir: workDir, title: 'Availability sync', cwd: `${HARBOR}/.claude/worktrees/availability-sync` });
    expect(found[1].gitBranch).toBeUndefined();   // '' in the records
    expect(found[2]).toMatchObject({
      configDir: null, accountId: 'acc-claude', transcriptPath: a.path, cwd: HARBOR, title: 'Plan the carer home screen', gitBranch: 'main', entrypoint: 'cli',
    });
    expect(found[2].linkedConversationId).toBeUndefined();
  });

  it("never lists Headcount's agents (cwd under ~/.headcount/), in a project scan or the storage review; MuxCode's own worktrees still list", async () => {
    const agentCwd = h.path('.headcount/worktrees/harbor/office-emp-0a1b2c3d-prd-0a1b2c3d');
    writeTranscript(workDir, { cwd: agentCwd, turns: [{ user: 'You have a new message.' }], mtimeMs: T0 + 9000 });
    const ours = writeTranscript(workDir, { cwd: h.path('.muxcode/worktrees/harbor/office-emp-1'), turns: [{ user: 'ours' }], mtimeMs: T0 });
    expect(await index.scanProject(agentCwd)).toEqual([]);
    expect(await index.scanProject(h.path('.headcount'))).toEqual([]);
    expect((await index.scanAll({ keep: () => true })).sessions.map((x) => x.sessionId)).toEqual([ours.sessionId]);
  });

  it('a subdirectory scan does not pick up the parent project', async () => {
    writeTranscript(personalDir, { cwd: HARBOR, turns: [{ user: 'root' }] });
    const sub = writeTranscript(personalDir, { cwd: `${HARBOR}/packages/api`, turns: [{ user: 'sub' }] });
    expect((await index.scanProject(`${HARBOR}/packages/api`)).map((s) => s.sessionId)).toEqual([sub.sessionId]);
  });

  it('reads top-level *.jsonl only and skips sidechains, sidecars, empty and cwd-less files', async () => {
    const main = writeTranscript(personalDir, { cwd: HARBOR, turns: [{ user: 'main session' }], mtimeMs: T0 });
    const slugDir = path.dirname(main.path);
    // Nested subagent transcript and a tool-results dir under <sid>/.
    fs.mkdirSync(path.join(slugDir, main.sessionId, 'subagents'), { recursive: true });
    fs.copyFileSync(main.path, path.join(slugDir, main.sessionId, 'subagents', 'agent-a1.jsonl'));
    // Legacy top-level sidechain file and a sidechain-only transcript.
    fs.copyFileSync(main.path, path.join(slugDir, 'agent-1234abcd.jsonl'));
    const side = JSON.stringify({ type: 'user', uuid: 'x1', parentUuid: null, isSidechain: true, cwd: HARBOR, sessionId: 's', message: { role: 'user', content: 'sub task' } });
    fs.writeFileSync(path.join(slugDir, '00000000-0000-4000-8000-000000000001.jsonl'), `${side}\n`);
    // Sidecars, memory dir, empty file, metadata-only file.
    fs.copyFileSync(main.path, path.join(slugDir, `${main.sessionId}.jsonl.compact.tmp.1`));
    fs.mkdirSync(path.join(slugDir, 'memory'));
    fs.writeFileSync(path.join(slugDir, '00000000-0000-4000-8000-000000000002.jsonl'), '');
    fs.writeFileSync(path.join(slugDir, '00000000-0000-4000-8000-000000000003.jsonl'), `${JSON.stringify({ type: 'ai-title', aiTitle: 'no cwd' })}\n`);
    // A dir named like a transcript.
    fs.mkdirSync(path.join(slugDir, '00000000-0000-4000-8000-000000000004.jsonl'));

    const found = await index.scanProject(HARBOR);
    expect(found.map((s) => s.sessionId)).toEqual([main.sessionId]);
  });

  it('falls back to "Untitled session" and tolerates missing profiles and a duplicate profile dir', async () => {
    accounts = [account('acc-claude', null), account('acc-dup', personalDir), account('acc-missing', h.path('.claude-missing'))];
    const rec = { type: 'user', uuid: 'u1', parentUuid: null, cwd: HARBOR, sessionId: 's', message: { role: 'user', content: '<command-name>/clear</command-name>' } };
    const dir = path.join(personalDir, 'projects', projectSlug(HARBOR));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'untitled.jsonl'), `${JSON.stringify(rec)}\n`);
    const found = await index.scanProject(HARBOR);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ sessionId: 'untitled', title: UNTITLED_SESSION, configDir: null, accountId: 'acc-claude' });
    expect(found[0].firstPrompt).toBeUndefined();
    expect(await new TranscriptIndex({ home: h.home, accounts: () => [] }).scanProject(HARBOR)).toEqual([]);
  });

  it('matches long-slug siblings that share the 200-char prefix (TF 3.3)', async () => {
    const long = `/Users/alex/Projects/${'nimbus-api/'.repeat(20)}harbor`;
    expect(long.length).toBeGreaterThan(200);
    const root = writeTranscript(personalDir, { cwd: long, turns: [{ user: 'long root' }], mtimeMs: T0 });
    const child = writeTranscript(workDir, { cwd: `${long}/packages/web`, turns: [{ user: 'long child' }], mtimeMs: T0 + 1 });
    writeTranscript(workDir, { cwd: `${long}-web`, turns: [{ user: 'long sibling' }], mtimeMs: T0 + 2 });
    expect(path.basename(path.dirname(root.path))).toBe(projectSlug(long));
    expect(path.basename(path.dirname(child.path))).not.toBe(projectSlug(long));
    expect((await index.scanProject(long)).map((s) => s.sessionId)).toEqual([child.sessionId, root.sessionId]);
  });

  it(`caps the result at ${SCAN_MAX_SESSIONS} newest sessions and logs it`, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const ids: string[] = [];
    for (let i = 0; i < SCAN_MAX_SESSIONS + 5; i++) {
      ids.push(writeTranscript(i % 2 ? workDir : personalDir, { cwd: HARBOR, turns: [{ user: `turn ${i}` }], mtimeMs: T0 + i * 1000 }).sessionId);
    }
    const found = await index.scanProject(HARBOR);
    expect(found).toHaveLength(SCAN_MAX_SESSIONS);
    expect(found[0].sessionId).toBe(ids.at(-1));
    expect(found.map((s) => s.sessionId)).toEqual(ids.slice(5).reverse());
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain(HARBOR);
  });
});

describe('TranscriptIndex.findLiveHolders', () => {
  const SID = '11111111-2222-4333-8444-555555555555';

  function deadPid(): number {
    const r = spawnSync(process.execPath, ['-e', '']);
    expect(r.pid).toBeGreaterThan(0);
    return r.pid!;
  }

  it('reports live holders in every managed profile and ignores dead pids, other sessions and junk', async () => {
    writeLiveSession(personalDir, { sessionId: SID, cwd: HARBOR, pid: process.pid });
    writeLiveSession(workDir, { sessionId: SID, cwd: HARBOR, pid: deadPid() });
    writeLiveSession(workDir, { sessionId: 'other-session', cwd: HARBOR, pid: process.pid });
    fs.writeFileSync(path.join(workDir, 'sessions', '99999.json'), '{not json');
    fs.writeFileSync(path.join(workDir, 'sessions', `${process.pid}.abcdef.key`), 'placeholder');
    const holders = await index.findLiveHolders(SID);
    expect(holders).toEqual([{ configDir: null, pid: process.pid }]);
  });

  it('counts EPERM (a process owned by another user) as alive', async () => {
    // pid 1 (launchd) is alive; for a non-root user kill(1, 0) fails with EPERM.
    writeLiveSession(workDir, { sessionId: SID, cwd: HARBOR, pid: 1 });
    expect(await index.findLiveHolders(SID)).toEqual([{ configDir: workDir, pid: 1 }]);
  });

  it('returns [] when no profile has a sessions dir', async () => {
    expect(await index.findLiveHolders(SID)).toEqual([]);
  });
});
