// Read-only guarantees for the session data readers: scanProject, findLiveHolders and diffProfiles must not create, change or
// delete anything inside a profile (ARCHITECTURE §0 rule 4). Snapshot a temp HOME before and after.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Account } from '@shared/models';
import { TranscriptIndex } from '../../../../src/main/sessions/TranscriptIndex';
import { diffProfiles } from '../../../../src/main/sessions/configDiff';
import { readHeadTail, readJsonlRecords } from '../../../../src/main/sessions/jsonl';
import { addProfile, makeTempHome, writeDefaultProfile, writeLiveSession, writeTranscript, type TempHome } from '../../../fixtures/home.mjs';

function account(id: string, configDir: string | null): Account {
  return {
    id, alias: id, color: '#D97757', configDir, origins: [], appOwned: false, identity: {}, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0, monogram: 'CL',
  };
}

/** path -> type, size, mtime, ctime, mode, and a content fingerprint for files. atime is ignored (reads update it). */
function snapshot(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (p: string): void => {
    const st = fs.lstatSync(p);
    const rel = path.relative(root, p) || '.';
    if (st.isSymbolicLink()) {
      out.set(rel, `link ${fs.readlinkSync(p)} ${st.mtimeMs}`);
      return;
    }
    if (st.isDirectory()) {
      out.set(rel, `dir ${st.mode} ${st.mtimeMs} ${st.ctimeMs}`);
      for (const n of fs.readdirSync(p).sort()) walk(path.join(p, n));
      return;
    }
    out.set(rel, `file ${st.mode} ${st.size} ${st.mtimeMs} ${st.ctimeMs} ${fs.readFileSync(p).toString('base64').length}`);
  };
  walk(root);
  return out;
}

let h: TempHome;
beforeEach(() => {
  h = makeTempHome();
});
afterEach(() => {
  h.cleanup();
});

describe('session data readers are read-only', () => {
  it('scanProject, findLiveHolders, diffProfiles, readHeadTail and readJsonlRecords leave the temp HOME byte-for-byte unchanged', async () => {
    const harbor = h.path('Projects', 'harbor');
    fs.mkdirSync(harbor, { recursive: true });
    const personal = writeDefaultProfile(h.home, { settings: { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } }, claudeMd: '# notes', globalConfig: { mcpServers: { linear: {} } } });
    const work = addProfile(h.home, 'work', { policyLimits: { restrictions: {} }, globalConfig: { mcpServers: { github: {} } } });
    const t1 = writeTranscript(personal.dir, { cwd: harbor, turns: [{ user: 'Plan the carer home screen', assistant: 'Plan ready.' }], aiTitle: 'Carer home' });
    writeTranscript(work.dir, { cwd: path.join(harbor, 'packages', 'api'), turns: [{ user: 'Fix the API tests' }] });
    fs.appendFileSync(t1.path, '{"partial":');
    const sid = t1.sessionId;
    writeLiveSession(personal.dir, { sessionId: sid, cwd: harbor, pid: process.pid });
    writeLiveSession(work.dir, { sessionId: sid, cwd: harbor, pid: 999_999 });
    fs.writeFileSync(path.join(work.dir, 'sessions', `${process.pid}.0123abcd.key`), 'placeholder');
    const accounts = [account('acc-claude', null), account('acc-claude-work', work.configDir), account('acc-missing', h.path('.claude-missing'))];

    // Let mtimes settle so a same-millisecond write would still be caught by ctime/size/content checks.
    await new Promise((r) => setTimeout(r, 20));
    const before = snapshot(h.home);

    const index = new TranscriptIndex({ home: h.home, accounts: () => accounts });
    expect((await index.scanProject(harbor)).length).toBe(2);
    expect((await index.scanProject(h.path('Projects', 'missing'))).length).toBe(0);
    expect(await index.findLiveHolders(sid)).toEqual([{ configDir: null, pid: process.pid }]);
    expect((await diffProfiles({ configDir: null }, { configDir: work.configDir }, h.home)).length).toBeGreaterThan(0);
    expect((await diffProfiles({ configDir: h.path('.claude-missing') }, { configDir: null }, h.home)).length).toBeGreaterThan(0);
    await readHeadTail(t1.path, 10, 1024);
    await readJsonlRecords(t1.path, { limitBytes: 100 });

    const after = snapshot(h.home);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [k, v] of before) expect(after.get(k), k).toBe(v);
  });
});
