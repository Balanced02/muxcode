// Adversarial review tests for sessions/TranscriptIndex.ts (false positives, symlinks, duplicates, unreadable files, bounded reads,
// live-holder edge cases).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Account } from '@shared/models';
import { TranscriptIndex, SCAN_MAX_SESSIONS } from '../../../../src/main/sessions/TranscriptIndex';
import { projectSlug } from '../../../../src/main/sessions/jsonl';
import { makeTempHome, writeLiveSession, writeTranscript, type TempHome } from '../../../fixtures/home.mjs';

const T0 = Date.UTC(2026, 8, 1, 12, 0, 0);
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

function account(id: string, configDir: string | null): Account {
  return {
    id, alias: id, color: '#D97757', configDir, origins: [], appOwned: false, identity: {}, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0, monogram: 'CL',
  };
}

let h: TempHome;
let personalDir: string;
let workDir: string;
let projectsRoot: string;   // real folders so realpath works: <home>/Projects
let HARBOR: string;
let accounts: Account[];
let index: TranscriptIndex;

beforeEach(() => {
  h = makeTempHome();
  personalDir = h.path('.claude');
  workDir = h.path('.claude-work');
  projectsRoot = h.path('Projects');
  HARBOR = path.join(projectsRoot, 'harbor');
  fs.mkdirSync(HARBOR, { recursive: true });
  accounts = [account('acc-claude', null), account('acc-claude-work', workDir)];
  index = new TranscriptIndex({ home: h.home, accounts: () => accounts });
});

afterEach(() => {
  vi.restoreAllMocks();
  // Undo chmods so cleanup can delete everything.
  const fix = (p: string): void => {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    fs.chmodSync(p, st.isDirectory() ? 0o755 : 0o644);
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) fix(path.join(p, n));
  };
  fix(h.home);
  h.cleanup();
});

describe('scanProject: prefix false positives and inclusion', () => {
  it('excludes every sibling whose slug shares the prefix, keeps real children that collide with a sibling slug', async () => {
    const siblings = ['harbor-web', 'harbor.web', 'harbor web', 'harbor_v2', 'harbor-', 'harbor--x'];
    for (const [i, name] of siblings.entries()) {
      writeTranscript(personalDir, { cwd: path.join(projectsRoot, name), turns: [{ user: `sibling ${i}` }], mtimeMs: T0 + i });
    }
    // "<harbor>/web" slugs to the same dir as "harbor-web": included because its cwd is inside the project.
    const child = writeTranscript(personalDir, { cwd: path.join(HARBOR, 'web'), turns: [{ user: 'child' }], mtimeMs: T0 + 100 });
    expect(path.dirname(child.path)).toBe(path.join(personalDir, 'projects', projectSlug(path.join(projectsRoot, 'harbor-web'))));
    // A parent dir and a prefix-of-name project are not included either.
    writeTranscript(personalDir, { cwd: projectsRoot, turns: [{ user: 'parent' }], mtimeMs: T0 + 200 });
    writeTranscript(personalDir, { cwd: path.join(projectsRoot, 'harb'), turns: [{ user: 'prefix' }], mtimeMs: T0 + 300 });
    expect((await index.scanProject(HARBOR)).map((s) => s.sessionId)).toEqual([child.sessionId]);
  });

  it('includes a deep worktree whose own slug is hashed (>200 chars) under a short project', async () => {
    const deep = path.join(HARBOR, '.claude', 'worktrees', 'availability-sync-'.repeat(12));
    expect(deep.replace(/[^a-zA-Z0-9]/g, '-').length).toBeGreaterThan(200);
    const t = writeTranscript(workDir, { cwd: deep, turns: [{ user: 'deep worktree' }] });
    expect(path.basename(path.dirname(t.path))).toMatch(/-[0-9a-z]+$/);
    expect((await index.scanProject(HARBOR)).map((s) => [s.sessionId, s.configDir])).toEqual([[t.sessionId, workDir]]);
  });

  it('uses the first recorded cwd: a later resume from elsewhere does not change membership', async () => {
    const t = writeTranscript(personalDir, {
      cwd: HARBOR, turns: [{ user: 'start here' }],
      extraRecords: [{ type: 'user', uuid: 'u9', parentUuid: null, cwd: '/Users/alex/Projects/tempo', sessionId: 'x', message: { role: 'user', content: 'moved' } }],
    });
    expect((await index.scanProject(HARBOR)).map((s) => s.sessionId)).toEqual([t.sessionId]);
  });

  it('finds cwd in the tail when the first 40 lines carry no cwd, and skips a transcript whose first chain record is a sidechain', async () => {
    const dir = path.join(personalDir, 'projects', projectSlug(HARBOR));
    fs.mkdirSync(dir, { recursive: true });
    const meta = Array.from({ length: 60 }, (_, i) => JSON.stringify({ type: 'file-history-snapshot', messageId: `m${i}`, snapshot: {} }));
    const chain = JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, isSidechain: false, cwd: HARBOR, sessionId: 'late-cwd', message: { role: 'user', content: 'late prompt' } });
    fs.writeFileSync(path.join(dir, 'late-cwd.jsonl'), `${meta.join('\n')}\n${chain}\n`);
    const side = JSON.stringify({ type: 'user', uuid: 'u2', parentUuid: null, isSidechain: true, cwd: HARBOR, sessionId: 'side', message: { role: 'user', content: 'sub' } });
    fs.writeFileSync(path.join(dir, 'side.jsonl'), `${side}\n${chain}\n`);
    const found = await index.scanProject(HARBOR);
    expect(found.map((s) => s.sessionId)).toEqual(['late-cwd']);
    expect(found[0]).toMatchObject({ title: 'late prompt', firstPrompt: 'late prompt' });
  });

  it('lists a transcript that is being written (partial last line)', async () => {
    const t = writeTranscript(personalDir, { cwd: HARBOR, turns: [{ user: 'in progress' }] });
    fs.appendFileSync(t.path, '{"type":"assistant","uuid":"half');
    expect((await index.scanProject(HARBOR)).map((s) => s.sessionId)).toEqual([t.sessionId]);
  });
});

describe('scanProject: paths, symlinks and duplicates', () => {
  it('realpaths a symlinked project path (the CLI records the realpath) and tolerates a trailing slash', async () => {
    const t = writeTranscript(personalDir, { cwd: HARBOR, turns: [{ user: 'via link' }] });
    const link = h.path('harbor-link');
    fs.symlinkSync(HARBOR, link);
    expect((await index.scanProject(link)).map((s) => s.sessionId)).toEqual([t.sessionId]);
    expect((await index.scanProject(`${HARBOR}/`)).map((s) => s.sessionId)).toEqual([t.sessionId]);
    // A project folder that was deleted is scanned by its given path.
    const gone = path.join(projectsRoot, 'nimbus-api');
    const g = writeTranscript(personalDir, { cwd: gone, turns: [{ user: 'gone' }] });
    expect((await index.scanProject(gone)).map((s) => s.sessionId)).toEqual([g.sessionId]);
  });

  it('returns [] for relative or empty paths instead of scanning the process cwd', async () => {
    writeTranscript(personalDir, { cwd: process.cwd(), turns: [{ user: 'process cwd' }] });
    expect(await index.scanProject('')).toEqual([]);
    expect(await index.scanProject('.')).toEqual([]);
    expect(await index.scanProject('Projects/harbor')).toEqual([]);
  });

  it('keeps the same session id in two profiles (copied transcript) as two rows, keyed by transcriptPath', async () => {
    const sid = '00000000-0000-4000-8000-00000000abcd';
    const a = writeTranscript(personalDir, { cwd: HARBOR, sessionId: sid, turns: [{ user: 'original' }], mtimeMs: T0 });
    const b = writeTranscript(workDir, { cwd: HARBOR, sessionId: sid, turns: [{ user: 'copy' }], mtimeMs: T0 + 1 });
    const found = await index.scanProject(HARBOR);
    expect(found.map((s) => [s.sessionId, s.configDir, s.transcriptPath])).toEqual([[sid, workDir, b.path], [sid, null, a.path]]);
  });

  it('lists a file reached through two profiles (symlinked projects/, TF 3.7) once, for the first account', async () => {
    const t = writeTranscript(personalDir, { cwd: HARBOR, turns: [{ user: 'shared' }] });
    fs.mkdirSync(workDir, { recursive: true });
    fs.symlinkSync(path.join(personalDir, 'projects'), path.join(workDir, 'projects'));
    const found = await index.scanProject(HARBOR);
    expect(found.map((s) => [s.sessionId, s.accountId])).toEqual([[t.sessionId, 'acc-claude']]);
    accounts = [accounts[1], accounts[0]];
    expect((await index.scanProject(HARBOR)).map((s) => [s.accountId, s.transcriptPath])).toEqual([['acc-claude-work', path.join(workDir, 'projects', path.basename(path.dirname(t.path)), `${t.sessionId}.jsonl`)]]);
  });

  it('follows a symlinked slug dir and a symlinked transcript file', async () => {
    const elsewhere = h.path('elsewhere');
    const t = writeTranscript(elsewhere, { cwd: HARBOR, turns: [{ user: 'linked dir' }] });
    fs.mkdirSync(path.join(personalDir, 'projects'), { recursive: true });
    fs.symlinkSync(path.dirname(t.path), path.join(personalDir, 'projects', projectSlug(HARBOR)));
    const u = writeTranscript(h.path('elsewhere2'), { cwd: path.join(HARBOR, 'api'), turns: [{ user: 'linked file' }], mtimeMs: T0 });
    const apiDir = path.join(workDir, 'projects', projectSlug(path.join(HARBOR, 'api')));
    fs.mkdirSync(apiDir, { recursive: true });
    fs.symlinkSync(u.path, path.join(apiDir, `${u.sessionId}.jsonl`));
    // A dangling symlink and a symlink loop are skipped.
    fs.symlinkSync(h.path('nowhere.jsonl'), path.join(apiDir, 'dangling.jsonl'));
    fs.symlinkSync(path.join(apiDir, 'loop-b.jsonl'), path.join(apiDir, 'loop-a.jsonl'));
    fs.symlinkSync(path.join(apiDir, 'loop-a.jsonl'), path.join(apiDir, 'loop-b.jsonl'));
    expect((await index.scanProject(HARBOR)).map((s) => s.sessionId).sort()).toEqual([t.sessionId, u.sessionId].sort());
  });

  it('tolerates a projects/ that is a file, a slug entry that is a file, and odd names', async () => {
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(workDir, 'projects'), 'not a dir');
    fs.mkdirSync(path.join(personalDir, 'projects'), { recursive: true });
    fs.writeFileSync(path.join(personalDir, 'projects', projectSlug(HARBOR)), 'not a dir');
    const ok = writeTranscript(personalDir, { cwd: path.join(HARBOR, 'x'), turns: [{ user: 'ok' }] });
    fs.writeFileSync(path.join(path.dirname(ok.path), '.jsonl'), `${JSON.stringify({ type: 'user', uuid: 'u', cwd: HARBOR, message: { content: 'hidden' } })}\n`);
    const found = await index.scanProject(HARBOR);
    expect(found.map((s) => s.sessionId).sort()).toEqual(['', ok.sessionId].sort());
  });
});

describe.skipIf(isRoot)('scanProject: unreadable entries', () => {
  it('skips an unreadable transcript and an unreadable slug dir without throwing', async () => {
    const good = writeTranscript(personalDir, { cwd: HARBOR, turns: [{ user: 'readable' }], mtimeMs: T0 });
    const bad = writeTranscript(personalDir, { cwd: HARBOR, turns: [{ user: 'unreadable' }], mtimeMs: T0 + 10 });
    fs.chmodSync(bad.path, 0o000);
    const lockedDir = writeTranscript(workDir, { cwd: path.join(HARBOR, 'locked'), turns: [{ user: 'locked' }] });
    fs.chmodSync(path.dirname(lockedDir.path), 0o000);
    expect((await index.scanProject(HARBOR)).map((s) => s.sessionId)).toEqual([good.sessionId]);
  });
});

describe('scanProject: bounded reads', () => {
  it(`400+ big transcripts: only the newest ${SCAN_MAX_SESSIONS} (+ one batch) are opened, and never read in full`, async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const pad = JSON.stringify({ type: 'assistant', uuid: 'pad', message: { content: [{ type: 'text', text: 'p'.repeat(400_000) }] } });
    const N = 420;
    const turns = Array.from({ length: 24 }, (_, j) => ({ user: `step ${j}`, assistant: 'ok' }));
    let size = 0;
    for (let i = 0; i < N; i++) {
      const t = writeTranscript(i % 2 ? workDir : personalDir, { cwd: HARBOR, turns: [{ user: `turn ${i}` }, ...turns], mtimeMs: T0 + i * 1000 });
      // 48+ small lines, then a large middle, then the last turn and the trailing metadata.
      const lines = fs.readFileSync(t.path, 'utf8').trimEnd().split('\n');
      fs.writeFileSync(t.path, `${lines.slice(0, 45).join('\n')}\n${pad}\n${lines.slice(45).join('\n')}\n`);
      fs.utimesSync(t.path, new Date(T0 + i * 1000), new Date(T0 + i * 1000));
      size = fs.statSync(t.path).size;
    }
    expect(size).toBeGreaterThan(400_000);

    const bytesByFile = new Map<string, number>();
    const realOpen = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof fs.promises.open>) => {
      const fh = await realOpen(...args);
      const file = String(args[0]);
      bytesByFile.set(file, bytesByFile.get(file) ?? 0);
      const realRead = fh.read.bind(fh) as (...a: unknown[]) => Promise<{ bytesRead: number }>;
      (fh as unknown as { read: (...a: unknown[]) => Promise<{ bytesRead: number }> }).read = async (...a: unknown[]) => {
        const r = await realRead(...a);
        bytesByFile.set(file, (bytesByFile.get(file) ?? 0) + r.bytesRead);
        return r;
      };
      return fh;
    });
    const readFile = vi.spyOn(fs.promises, 'readFile');
    const createReadStream = vi.spyOn(fs, 'createReadStream');

    const t0 = performance.now();
    const found = await index.scanProject(HARBOR);
    const ms = performance.now() - t0;

    expect(found).toHaveLength(SCAN_MAX_SESSIONS);
    expect(found[0]).toMatchObject({ title: 'step 23', firstPrompt: `turn ${N - 1}` });
    expect(bytesByFile.size).toBeGreaterThanOrEqual(SCAN_MAX_SESSIONS);   // the spy saw the reads
    expect(bytesByFile.size).toBeLessThanOrEqual(SCAN_MAX_SESSIONS + 16);
    for (const [file, bytes] of bytesByFile) {
      expect(bytes, path.basename(file)).toBeLessThan(size);
      // head: one 64 KB chunk holds the first 40 lines; tail: 64 KB + 1.
      expect(bytes, path.basename(file)).toBeLessThanOrEqual(64 * 1024 + 64 * 1024 + 1);
    }
    expect(readFile).not.toHaveBeenCalled();
    expect(createReadStream).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(ms).toBeLessThan(3000);
  });
});

describe('findLiveHolders: adversarial registry files', () => {
  const SID = '11111111-2222-4333-8444-555555555555';

  it('falls back to the file-name pid when the pid field is missing or bogus; ignores junk shapes', async () => {
    const dir = path.join(workDir, 'sessions');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ sessionId: SID }));
    const pdir = path.join(personalDir, 'sessions');
    fs.mkdirSync(pdir, { recursive: true });
    fs.writeFileSync(path.join(pdir, `${process.pid}.json`), JSON.stringify({ sessionId: SID, pid: 'not-a-pid' }));
    fs.writeFileSync(path.join(pdir, '0.json'), JSON.stringify({ sessionId: SID, pid: -5 }));             // pid 0 must never be probed
    fs.writeFileSync(path.join(pdir, '99999999999.json'), JSON.stringify({ sessionId: SID }));           // out of range
    fs.writeFileSync(path.join(pdir, '12.json'), 'null');
    fs.writeFileSync(path.join(pdir, '13.json'), JSON.stringify([SID]));
    fs.writeFileSync(path.join(pdir, 'abc.json'), JSON.stringify({ sessionId: SID, pid: process.pid }));  // not <pid>.json
    fs.mkdirSync(path.join(pdir, '14.json'));
    const kill = vi.spyOn(process, 'kill');
    expect(await index.findLiveHolders(SID)).toEqual([{ configDir: null, pid: process.pid }, { configDir: workDir, pid: process.pid }]);
    expect(kill.mock.calls.every(([pid, sig]) => (pid as number) > 0 && sig === 0)).toBe(true);
  });

  it('never reads the secret .key files and returns [] for an empty session id', async () => {
    writeLiveSession(personalDir, { sessionId: SID, cwd: HARBOR, pid: process.pid });
    fs.writeFileSync(path.join(personalDir, 'sessions', `${process.pid}.0123abcd.key`), 'placeholder');
    fs.writeFileSync(path.join(personalDir, 'sessions', `${process.pid}.json.key`), 'placeholder');
    const readFile = vi.spyOn(fs.promises, 'readFile');
    expect(await index.findLiveHolders(SID)).toHaveLength(1);
    expect(readFile.mock.calls.map(([p]) => String(p)).filter((p) => p.endsWith('.key'))).toEqual([]);
    writeLiveSession(personalDir, { sessionId: '', cwd: HARBOR, pid: process.pid });
    expect(await index.findLiveHolders('')).toEqual([]);
  });

  it('a profile listed twice (default + its explicit dir) reports a holder once', async () => {
    accounts = [account('acc-claude', null), account('acc-dup', `${personalDir}/`)];
    writeLiveSession(personalDir, { sessionId: SID, cwd: HARBOR, pid: process.pid });
    expect(await index.findLiveHolders(SID)).toEqual([{ configDir: null, pid: process.pid }]);
  });
});
