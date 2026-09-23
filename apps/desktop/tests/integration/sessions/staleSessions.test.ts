// Settings › Storage (ARCHITECTURE §5.8c): the census of Claude sessions on disk that nothing in MuxCode claims, and the reviewed
// deletion of them. Nothing here touches a real profile — the harness's temp HOME holds both profiles and every transcript below is
// written by the test.
//
// This is the first code in the app that unlinks files no MuxCode record names, so most of these tests are about what it must REFUSE to
// offer and what it must REFUSE to delete. The claim test is reachability, by all three keys a record can hold: the resolved path, the
// file's `dev:ino` (two profiles can reach one file through a shared or symlinked `projects/`, TF 3.7) and the Claude session id.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StaleScan, StaleSession } from '@shared/models';
import { StaleSessions } from '../../../src/main/sessions/StaleSessions';
import { makeHarness, type Harness } from './harness';

let H: Harness;
let stale: StaleSessions;
let restore: (() => void)[] = [];

beforeEach(async () => {
  H = await makeHarness();
  restore = [];
  stale = new StaleSessions({ home: H.home, accounts: () => H.accounts, store: H.store, index: H.index, now: () => 1_700_000_000_000 });
});

afterEach(async () => {
  for (const f of restore.splice(0)) f();
  await H.cleanup();
});

const profileRoot = (configDir: string | null): string => configDir ?? path.join(H.home, '.claude');
const SLUG = '-Users-alex-Projects-atlas';

/** A transcript that looks enough like the CLI's for `describe` to parse a cwd and a title out of it. */
function writeTranscript(configDir: string | null, sid: string, o: { cwd?: string; slug?: string } = {}): string {
  const dir = path.join(profileRoot(configDir), 'projects', o.slug ?? SLUG);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${sid}.jsonl`);
  const cwd = o.cwd ?? '/Users/alex/Projects/atlas';
  fs.writeFileSync(file, [
    JSON.stringify({ type: 'user', uuid: 'u1', cwd, sessionId: sid, message: { role: 'user', content: 'Why does the deploy hang?' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a1', cwd, message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }] } }),
  ].join('\n') + '\n');
  return file;
}

/** The per-id files the CLI keeps beside a transcript (TF 3.1). */
function writeSidecars(configDir: string | null, sid: string): string[] {
  const root = profileRoot(configDir);
  const made: string[] = [];
  for (const d of ['file-history', 'tasks', 'session-env']) {
    const dir = path.join(root, d, sid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '1.json'), '{}');
    made.push(dir);
  }
  const debug = path.join(root, 'debug', `${sid}.txt`);
  fs.mkdirSync(path.dirname(debug), { recursive: true });
  fs.writeFileSync(debug, 'log\n');
  made.push(debug);
  return made;
}

/** Point a conversation on record at a transcript, so the scan must treat it as claimed. */
function claim(transcriptPath: string, sid: string, configDir: string | null, title = 'A session MuxCode lists'): string {
  const c = H.store.createConversation({ projectId: H.project.id, permissionMode: 'default', origin: 'imported', title });
  H.store.appendSegment(c.id, { accountId: configDir === null ? H.personal.id : H.work.id, configDir, claudeSessionId: sid, transcriptPath, startedAt: 1 });
  return c.id;
}

const row = (scan: StaleScan, sid: string): StaleSession | undefined => scan.sessions.find((s) => s.sessionId === sid);

describe('storage.scan: what it offers', () => {
  it('lists a transcript no record claims, with exactly what deleting it would unlink', async () => {
    const sid = '00000000-0000-4000-9000-0000000a0001';
    const file = writeTranscript(null, sid);
    const made = writeSidecars(null, sid);

    const scan = await stale.scan();
    const found = row(scan, sid)!;
    expect(found).toBeTruthy();
    expect(found.reason).toBe('no-record');
    expect(found.transcriptPath).toBe(file);
    expect(found.cwd).toBe('/Users/alex/Projects/atlas');
    expect(found.deletable).toBe(true);
    // Every path it would unlink is named: the transcript, file-history, and the rest of the per-id footprint.
    expect(found.paths.map((p) => p.path).sort()).toEqual([file, ...made].sort());
    expect(found.paths.find((p) => p.path === file)!.kind).toBe('transcript');
    expect(found.paths.find((p) => p.path.includes('file-history'))!.kind).toBe('file-history');
    expect(found.sizeBytes).toBeGreaterThan(0);
    expect(scan.scannedAt).toBe(1_700_000_000_000);
  });

  it('never offers a transcript a record claims — by path, by session id, or by dev:ino through a second profile', async () => {
    const byPath = '00000000-0000-4000-9000-0000000a0011';
    const bySid = '00000000-0000-4000-9000-0000000a0012';
    const byInode = '00000000-0000-4000-9000-0000000a0013';
    const pathFile = writeTranscript(null, byPath);
    writeTranscript(null, bySid);
    const inodeFile = writeTranscript(null, byInode);

    claim(pathFile, 'some-other-id', null);                       // the same file, a different id: the path must still protect it
    claim('/nowhere/at/all.jsonl', bySid, null);                  // the same id, a path that does not exist: the id must protect it
    // A hard link is the same file by dev:ino under a different path — exactly the shared-`projects/` case of TF 3.7.
    const linked = path.join(profileRoot(H.work.configDir), 'projects', SLUG, `${byInode}.jsonl`);
    fs.mkdirSync(path.dirname(linked), { recursive: true });
    fs.linkSync(inodeFile, linked);
    claim(linked, 'yet-another-id', H.work.configDir);

    const scan = await stale.scan();
    expect(row(scan, byPath)).toBeUndefined();
    expect(row(scan, bySid)).toBeUndefined();
    expect(row(scan, byInode)).toBeUndefined();
    expect(scan.claimed).toBeGreaterThanOrEqual(3);
  });

  it('never offers an ARCHIVED session: it is a record, and it has its own list', async () => {
    const sid = '00000000-0000-4000-9000-0000000a0021';
    const file = writeTranscript(null, sid);
    const id = claim(file, sid, null, 'Archived, not gone');
    H.store.archiveConversation(id);

    const scan = await stale.scan();
    expect(row(scan, sid)).toBeUndefined();
  });

  it('reports the files the CLI left behind when the transcript is already gone', async () => {
    const sid = '00000000-0000-4000-9000-0000000a0031';
    const made = writeSidecars(null, sid);

    const scan = await stale.scan();
    const found = row(scan, sid)!;
    expect(found.reason).toBe('sidecar-only');
    expect(found.transcriptPath).toBeUndefined();
    expect(found.paths.map((p) => p.path).sort()).toEqual([...made].sort());
    expect(found.deletable).toBe(true);
  });

  it("does not call an agent run's edit history an orphan while its conversation is still on disk", async () => {
    const sid = '00000000-0000-4000-9000-0000000a0041';
    writeSidecars(null, sid);
    // Only an `agent-<sid>.jsonl` exists for this id, which is a sidechain of a live conversation, not a dead session.
    const dir = path.join(profileRoot(null), 'projects', SLUG);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `agent-${sid}.jsonl`), `${JSON.stringify({ type: 'assistant', uuid: 'a1' })}\n`);

    const scan = await stale.scan();
    expect(row(scan, sid)).toBeUndefined();
  });

  it('a symlinked transcript is reported with its reason and cannot be ticked', async () => {
    const sid = '00000000-0000-4000-9000-0000000a0051';
    const real = path.join(H.home, 'elsewhere.jsonl');
    fs.writeFileSync(real, `${JSON.stringify({ type: 'user', uuid: 'u1', cwd: '/Users/alex/Projects/atlas', message: { role: 'user', content: 'hi' } })}\n`);
    const dir = path.join(profileRoot(null), 'projects', SLUG);
    fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(real, path.join(dir, `${sid}.jsonl`));

    const scan = await stale.scan();
    const found = row(scan, sid)!;
    expect(found.deletable).toBe(false);
    expect(found.blocked[0]!.reason).toContain('symbolic link');
    expect(found.paths).toEqual([]);
    expect(fs.existsSync(real)).toBe(true);
  });

  it('an unreadable directory is reported instead of vanishing, so an empty list is never a lie', async () => {
    const dir = path.join(profileRoot(null), 'projects', SLUG);
    fs.mkdirSync(dir, { recursive: true });
    writeTranscript(null, '00000000-0000-4000-9000-0000000a0061');
    fs.chmodSync(dir, 0o000);
    restore.push(() => fs.chmodSync(dir, 0o755));

    const scan = await stale.scan();
    expect(scan.unreadable.map((u) => u.path)).toContain(dir);
  });
});

describe('storage.remove: what it refuses', () => {
  const reviewedFor = async (sid: string) => {
    const scan = await stale.scan();
    const found = row(scan, sid)!;
    return {
      scannedAt: scan.scannedAt,
      sessions: [{ sessionId: found.sessionId, configDir: found.configDir, paths: found.paths.map((p) => p.path), lastModified: found.lastModified }],
    };
  };

  it('deletes exactly the reviewed paths and reports what really went', async () => {
    const sid = '00000000-0000-4000-9000-0000000b0001';
    const file = writeTranscript(null, sid);
    const made = writeSidecars(null, sid);
    const reviewed = await reviewedFor(sid);

    const result = await stale.remove(reviewed);
    expect(result.removedSessions).toBe(1);
    expect(result.blocked).toEqual([]);
    expect(result.deleted.sort()).toEqual([file, ...made].sort());
    expect(result.freedBytes).toBeGreaterThan(0);
    for (const p of [file, ...made]) expect(fs.existsSync(p)).toBe(false);
  });

  it('a path that was not reviewed is never unlinked', async () => {
    const sid = '00000000-0000-4000-9000-0000000b0011';
    const file = writeTranscript(null, sid);
    const made = writeSidecars(null, sid);
    const reviewed = await reviewedFor(sid);
    // The owner saw the transcript only. Everything else must survive, even though main re-derives the whole footprint.
    reviewed.sessions[0]!.paths = [file];

    await expect(stale.remove(reviewed)).rejects.toThrow(/changed on disk since you reviewed it/);
    expect(fs.existsSync(file)).toBe(true);
    for (const p of made) expect(fs.existsSync(p)).toBe(true);
  });

  it('a configDir outside the managed profiles refuses the whole call and deletes nothing', async () => {
    const sid = '00000000-0000-4000-9000-0000000b0021';
    const file = writeTranscript(null, sid);
    const reviewed = await reviewedFor(sid);
    reviewed.sessions[0]!.configDir = path.join(H.home, '.claude-not-managed');

    await expect(stale.remove(reviewed)).rejects.toThrow(/not one MuxCode manages/);
    expect(fs.existsSync(file)).toBe(true);
  });

  it('a row that gained a file since the scan refuses the whole call', async () => {
    const sid = '00000000-0000-4000-9000-0000000b0031';
    const file = writeTranscript(null, sid);
    const reviewed = await reviewedFor(sid);
    // An agent wrote a sidecar between the review and the click: it was never on screen, so nothing may go.
    const late = writeSidecars(null, sid);

    await expect(stale.remove(reviewed)).rejects.toThrow(/changed on disk since you reviewed it/);
    expect(fs.existsSync(file)).toBe(true);
    for (const p of late) expect(fs.existsSync(p)).toBe(true);
  });

  it('a row that became claimed by a record refuses the whole call', async () => {
    const sid = '00000000-0000-4000-9000-0000000b0041';
    const file = writeTranscript(null, sid);
    const reviewed = await reviewedFor(sid);
    claim(file, sid, null, 'Imported while the dialog was open');

    await expect(stale.remove(reviewed)).rejects.toThrow(/now uses those files/);
    expect(fs.existsSync(file)).toBe(true);
  });

  it('a session id with a path separator in it is refused before any path is built', async () => {
    const sid = '00000000-0000-4000-9000-0000000b0051';
    writeTranscript(null, sid);
    const reviewed = await reviewedFor(sid);
    reviewed.sessions[0]!.sessionId = `../../${sid}`;

    await expect(stale.remove(reviewed)).rejects.toThrow(/not one MuxCode can act on/);
  });

  it('an undeletable file is named in blocked while the rest still goes', async () => {
    const sid = '00000000-0000-4000-9000-0000000b0061';
    const file = writeTranscript(null, sid);
    const made = writeSidecars(null, sid);
    const reviewed = await reviewedFor(sid);
    // The transcript's own directory is read-only, so its unlink fails while the sidecars under other roots still go.
    const slugDir = path.dirname(file);
    fs.chmodSync(slugDir, 0o500);
    restore.push(() => fs.chmodSync(slugDir, 0o755));

    const result = await stale.remove(reviewed);
    expect(result.blocked.map((b) => b.what)).toContain(file);
    expect(result.blocked[0]!.reason).toMatch(/could not delete it/);
    expect(fs.existsSync(file)).toBe(true);
    for (const p of made) expect(fs.existsSync(p)).toBe(false);
    // A removal that left something behind is not a whole session removed.
    expect(result.removedSessions).toBe(0);
  });

  it('an empty review does nothing and says so', async () => {
    const result = await stale.remove({ scannedAt: 1, sessions: [] });
    expect(result).toEqual({ deleted: [], freedBytes: 0, removedSessions: 0, blocked: [] });
  });
});
