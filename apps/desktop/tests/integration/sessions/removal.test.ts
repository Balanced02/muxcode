// Removing a session for good (ARCHITECTURE §5.8 "Removing a session"): conversations.previewRemove and conversations.remove(opts).
// Nothing here touches a real profile: the harness's temp HOME holds both profiles and the fake CLI writes every transcript. The one
// path that lives outside a profile, the CLI's tmp mirror, is exercised against a root inside the test's own temp dir.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sessionFootprint, tmpMirrorRoot } from '../../../src/main/sessions/history';
import { alive, makeHarness, type Harness } from './harness';

let H: Harness;
/** Directories a test made read-only to provoke a failed unlink; restored before cleanup whatever happens. */
let restore: (() => void)[] = [];

beforeEach(async () => {
  H = await makeHarness();
  restore = [];
});

afterEach(async () => {
  for (const f of restore.splice(0)) f();
  const pids = H.log().map((l) => l.pid);
  await H.cleanup();
  expect(pids.filter(alive)).toEqual([]);
});

const profileRoot = (configDir: string | null): string => configDir ?? path.join(H.home, '.claude');
const lists = (p: { changedFiles: string[]; ignoredFiles: string[]; ignoredTruncated: boolean }) =>
  ({ changedFiles: p.changedFiles, ignoredFiles: p.ignoredFiles, ignoredTruncated: p.ignoredTruncated });

/** The `<sid>/subagents/agent-*.jsonl` a Task writes next to a transcript (TF 3.1), plus its `.meta.json`. */
function writeSidecar(transcriptPath: string): string {
  const dir = path.join(path.dirname(transcriptPath), path.basename(transcriptPath, '.jsonl'), 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agent-1.meta.json'), JSON.stringify({ toolUseId: 'toolu_1' }));
  fs.writeFileSync(path.join(dir, 'agent-1.jsonl'), `${JSON.stringify({ type: 'assistant', uuid: 'a1' })}\n`);
  return path.dirname(dir);
}

/**
 * The rest of what the CLI keys to one session id inside one config dir (TF 3.1's inventory, TF 3.7's retention sweep). The fake CLI
 * only writes the transcript, so the test writes what a real run would have left beside it.
 */
function writeFootprint(configDir: string | null, transcriptPath: string) {
  const root = profileRoot(configDir);
  const sid = path.basename(transcriptPath, '.jsonl');
  const slugDir = path.dirname(transcriptPath);
  const superseded = `${transcriptPath}.superseded-1700000000000`;
  fs.copyFileSync(transcriptPath, superseded);                                // a VERBATIM COPY of the conversation
  const others = [`${sid}.desktop-released.json`, `${sid}.ccr-tip.json`, `${sid}.precompact.json`, `${sid}.dir-sync.json`,
    `${sid}.cast`, `${sid}.jsonl.compact.tmp.7`].map((n) => path.join(slugDir, n));
  for (const p of others) fs.writeFileSync(p, '{}');
  const sidecar = writeSidecar(transcriptPath);
  const fileHistory = path.join(root, 'file-history', sid);
  fs.mkdirSync(fileHistory, { recursive: true });
  fs.writeFileSync(path.join(fileHistory, '0123456789abcdef@v1'), 'export const app = 1;\n');   // a copy of the owner's own source file
  const dirs = ['tasks', 'session-env'].map((d) => path.join(root, d, sid));
  for (const d of dirs) {
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '1.json'), '{}');
  }
  const debug = path.join(root, 'debug', `${sid}.txt`);
  fs.mkdirSync(path.dirname(debug), { recursive: true });
  fs.writeFileSync(debug, 'debug log\n');
  // Not the session's, and none of it may go: the project's auto memory and a neighbouring session's transcript.
  const memory = path.join(slugDir, 'memory', 'MEMORY.md');
  fs.mkdirSync(path.dirname(memory), { recursive: true });
  fs.writeFileSync(memory, '# remembered\n');
  const neighbour = path.join(slugDir, '11111111-2222-4333-8444-555555555555.jsonl');
  fs.writeFileSync(neighbour, '{"type":"user"}\n');
  return { sid, superseded, others, sidecar, fileHistory, dirs, debug, memory, neighbour };
}

/** A two-segment conversation: one segment in the default profile, one in the work profile, each with its own transcript + sidecar. */
async function twoProfileConversation() {
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
  await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
  await H.sm.continueOn(conv.id, H.work.id, { mode: 'clean', acknowledgeCrossOrg: true, message: 'Carry on' });
  await H.waitFor(() => (H.state(conv.id)?.phase === 'idle' ? true : undefined), 'the new segment to settle');
  await H.sm.stop(conv.id);
  const segments = H.store.getConversation(conv.id)!.segments;
  expect(segments).toHaveLength(2);
  expect(segments[0]!.configDir).toBeNull();
  expect(segments[1]!.configDir).toBe(H.work.configDir);
  const sidecars = segments.map((s) => writeSidecar(s.transcriptPath));
  return { conv, segments, sidecars };
}

/** A one-segment session in an app-created worktree, stopped, with an uncommitted file nobody has reviewed yet. */
async function worktreeConversation(branch: string) {
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, worktree: { branch } });
  await H.sendAndWait(conv.id, 'Hello');
  await H.sm.stop(conv.id);
  const seg = H.store.latestSegment(conv.id)!;
  const cwd = H.store.getConversation(conv.id)!.cwd;
  return { conv, seg, cwd };
}

describe('previewRemove', () => {
  it('names every segment\'s transcript with its account and size, across both profiles', async () => {
    const { conv, segments, sidecars } = await twoProfileConversation();

    const preview = await H.sm.previewRemove(conv.id);
    expect(preview.transcripts.map((t) => t.path)).toEqual(segments.map((s) => s.transcriptPath));
    expect(preview.transcripts.map((t) => t.accountAlias)).toEqual(['claude', 'claude-work']);
    for (const t of preview.transcripts) expect(t.sizeBytes).toBe(fs.statSync(t.path).size);
    expect(preview.transcripts.every((t) => t.sizeBytes > 0)).toBe(true);
    expect(preview.otherPaths).toEqual(sidecars);            // the `<sid>/` sidecars go with them, named rather than implied
    expect(preview.fileHistory).toEqual([]);
    expect(preview.worktree).toBeUndefined();
    expect(preview.blocked).toEqual([]);
  });

  it('names the whole per-session footprint: the superseded copy as a transcript, file-history apart, the rest as other paths', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.stop(conv.id);
    const seg = H.store.latestSegment(conv.id)!;
    const f = writeFootprint(null, seg.transcriptPath);

    const preview = await H.sm.previewRemove(conv.id);
    // `.jsonl.superseded-*` holds the same conversation text, so it is a transcript and not a support file (TF 3.1).
    expect(preview.transcripts.map((t) => t.path).sort()).toEqual([seg.transcriptPath, f.superseded].sort());
    expect(preview.transcripts.every((t) => t.accountAlias === 'claude' && t.sizeBytes > 0)).toBe(true);
    // file-history is the owner's own source files, so the dialog can name it separately.
    expect(preview.fileHistory).toEqual([{ path: f.fileHistory, fileCount: 1 }]);
    expect(preview.otherPaths.sort()).toEqual([f.sidecar, ...f.others, ...f.dirs, f.debug].sort());
    expect(preview.otherPaths).not.toContain(path.dirname(f.memory));
    expect(preview.otherPaths).not.toContain(f.neighbour);
    expect(preview.blocked).toEqual([]);
  });

  it('blocks a transcript another session also lists, one that is already gone, and one outside every managed profile', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.stop(conv.id);
    const shared = H.store.latestSegment(conv.id)!;

    // A second session that lists the very same file — an imported session, or one reached through a shared `projects/` (TF 3.7).
    const other = await H.sm.create(H.project.id, { accountId: H.personal.id });
    H.store.renameConversation(other.id, 'Tempo release notes');
    H.store.appendSegment(other.id, {
      accountId: H.personal.id, configDir: null, claudeSessionId: shared.claudeSessionId,
      transcriptPath: shared.transcriptPath, startedAt: Date.now(),
    });
    // …plus a segment whose file the CLI never wrote, and one written outside every profile MuxCode manages.
    const missing = path.join(path.dirname(shared.transcriptPath), 'deadbeef-0000-4000-8000-000000000000.jsonl');
    const outside = path.join(H.repo, 'notes', 'stray.jsonl');
    fs.mkdirSync(path.dirname(outside), { recursive: true });
    fs.writeFileSync(outside, '{}\n');
    for (const [i, p] of [missing, outside].entries()) {
      H.store.appendSegment(conv.id, {
        accountId: H.personal.id, configDir: null, claudeSessionId: `seg-${i}`, transcriptPath: p, startedAt: Date.now(),
      });
    }

    const preview = await H.sm.previewRemove(conv.id);
    expect(preview.transcripts).toEqual([]);
    expect(preview.blocked).toEqual([
      { what: shared.transcriptPath, kind: 'transcript', reason: 'Another session (“Tempo release notes”) uses the same transcript file, so it stays.' },
      { what: missing, kind: 'transcript', reason: 'Already gone from disk.' },
      { what: outside, kind: 'transcript', reason: 'Outside every profile MuxCode manages, so MuxCode does not delete it.' },
    ]);

    // …and the removal really leaves them, and says so rather than reporting a clean success.
    const result = await H.sm.remove(conv.id, { transcripts: true });
    expect(result.deleted).toEqual([]);
    expect(result.blocked).toEqual(preview.blocked);
    expect(fs.existsSync(shared.transcriptPath)).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
    expect((await H.sm.open(other.id)).items.some((i) => i.kind === 'user')).toBe(true);
  });
});

describe('remove with options', () => {
  it('deletes every segment\'s transcript and its sidecar, in both profiles, and then the record', async () => {
    const { conv, segments, sidecars } = await twoProfileConversation();
    for (const s of segments) expect(fs.existsSync(s.transcriptPath)).toBe(true);

    const result = await H.sm.remove(conv.id, { transcripts: true });

    expect(result).toMatchObject({ removed: true, worktreeRemoved: false, blocked: [] });
    expect(result.deleted.sort()).toEqual([...segments.map((s) => s.transcriptPath), ...sidecars].sort());
    for (const s of segments) expect(fs.existsSync(s.transcriptPath)).toBe(false);
    for (const dir of sidecars) expect(fs.existsSync(dir)).toBe(false);
    expect(H.store.getConversation(conv.id)).toBeUndefined();
    // The profile folders themselves are untouched: only the session's own files went.
    for (const s of segments) expect(fs.existsSync(path.dirname(s.transcriptPath))).toBe(true);
  });

  it('deletes the whole footprint, including the superseded copy of the transcript, and nothing that is not the session\'s', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.stop(conv.id);
    const seg = H.store.latestSegment(conv.id)!;
    const f = writeFootprint(null, seg.transcriptPath);

    const result = await H.sm.remove(conv.id, { transcripts: true });

    expect(result.blocked).toEqual([]);
    for (const p of [seg.transcriptPath, f.superseded, f.sidecar, f.fileHistory, f.debug, ...f.others, ...f.dirs]) {
      expect([p, fs.existsSync(p)]).toEqual([p, false]);
    }
    // "it should not keep transcript or anything": no file under the profile still carries the session id.
    const slugDir = path.dirname(seg.transcriptPath);
    expect(fs.readdirSync(slugDir).filter((n) => n.startsWith(f.sid))).toEqual([]);
    expect(fs.existsSync(path.join(profileRoot(null), 'file-history'))).toBe(true);     // the folder stays, the session's dir goes
    expect(fs.existsSync(f.memory)).toBe(true);                                         // the project's auto memory is not the session's
    expect(fs.existsSync(f.neighbour)).toBe(true);                                      // and neither is the session beside it
  });

  it('deletes the copy in an account removed from MuxCode since: the segment\'s recorded config dir is still planned', async () => {
    const { conv, segments, sidecars } = await twoProfileConversation();
    H.accounts.splice(H.accounts.indexOf(H.work), 1);           // accounts.forget: the profile stays on disk

    const preview = await H.sm.previewRemove(conv.id);
    expect(preview.transcripts.map((t) => t.accountAlias)).toEqual(['claude', 'a removed account']);
    const result = await H.sm.remove(conv.id, { transcripts: true });

    expect(result.blocked).toEqual([]);
    expect(result.deleted.sort()).toEqual([...segments.map((s) => s.transcriptPath), ...sidecars].sort());
    for (const s of segments) expect(fs.existsSync(s.transcriptPath)).toBe(false);
  });

  it('finds a transcript again by session id when the recorded path is stale, rather than calling it already gone', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.stop(conv.id);
    const seg = H.store.latestSegment(conv.id)!;
    const stale = path.join(profileRoot(null), 'projects', '-Users-alex-moved-away', `${seg.claudeSessionId}.jsonl`);
    H.store.updateSegment(conv.id, seg.id, { transcriptPath: stale });

    const result = await H.sm.remove(conv.id, { transcripts: true });

    expect(result.blocked).toEqual([]);
    expect(result.deleted).toContain(seg.transcriptPath);
    expect(fs.existsSync(seg.transcriptPath)).toBe(false);
  });

  it('deletes the session\'s legacy todos/ files and no other session\'s', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.stop(conv.id);
    const sid = H.store.latestSegment(conv.id)!.claudeSessionId;
    const todos = path.join(profileRoot(null), 'todos');
    fs.mkdirSync(todos, { recursive: true });
    const own = [`${sid}.json`, `${sid}-agent-${sid}.json`, `${sid}-agent-a1b2.json`].map((n) => path.join(todos, n));
    const neighbour = path.join(todos, '11111111-2222-4333-8444-555555555555-agent-x.json');
    for (const p of [...own, neighbour]) fs.writeFileSync(p, '[]');

    const result = await H.sm.remove(conv.id, { transcripts: true });

    expect(result.blocked).toEqual([]);
    for (const p of own) {
      expect(result.deleted).toContain(p);
      expect(fs.existsSync(p)).toBe(false);
    }
    expect(fs.existsSync(neighbour)).toBe(true);
  });

  it('hands the transcripts and sidecars to forgetToolImages while they are still on disk', async () => {
    const { conv, segments, sidecars } = await twoProfileConversation();
    const seen: { path: string; present: boolean }[] = [];
    H.forgetToolImages = async (paths) => { for (const p of paths) seen.push({ path: p, present: fs.existsSync(p) }); };

    await H.sm.remove(conv.id, { transcripts: true });

    expect(seen.map((s) => s.path).sort()).toEqual([...segments.map((s) => s.transcriptPath), ...sidecars].sort());
    expect(seen.every((s) => s.present)).toBe(true);
  });

  it('removes the app-created worktree with its reviewed files, then the transcript, then the record', async () => {
    const { conv, seg, cwd } = await worktreeConversation('session/availability-sync');
    fs.writeFileSync(path.join(cwd, 'scratch.txt'), 'work in progress\n');     // uncommitted, and about to be reviewed

    const preview = await H.sm.previewRemove(conv.id);
    expect(preview.worktree).toMatchObject({ path: cwd, branch: 'session/availability-sync', changedFiles: ['scratch.txt'] });
    expect(preview.blocked).toEqual([]);
    expect(preview.transcripts.map((t) => t.path)).toEqual([seg.transcriptPath]);

    const result = await H.sm.remove(conv.id, { transcripts: true, worktree: { expected: lists(preview.worktree!) } });

    expect(result).toMatchObject({ removed: true, worktreeRemoved: true, blocked: [] });
    expect(result.deleted).toContain(cwd);
    expect(fs.existsSync(cwd)).toBe(false);
    expect(fs.existsSync(seg.transcriptPath)).toBe(false);
    expect(H.store.getConversation(conv.id)).toBeUndefined();
  });

  it('refuses when the worktree gained a file after the owner read the dialog, and that refusal changes nothing', async () => {
    const { conv, seg, cwd } = await worktreeConversation('session/moving-target');
    const preview = await H.sm.previewRemove(conv.id);
    expect(preview.worktree!.changedFiles).toEqual([]);

    // An agent (or a shell) writes while the confirmation is on screen. It was never shown, so it is never deleted.
    fs.writeFileSync(path.join(cwd, 'unreviewed.txt'), 'the agent wrote this after the dialog opened\n');

    await expect(H.sm.remove(conv.id, { transcripts: true, worktree: { expected: lists(preview.worktree!) } }))
      .rejects.toThrow(/changed since you reviewed it.*unreviewed\.txt/s);
    expect(fs.existsSync(path.join(cwd, 'unreviewed.txt'))).toBe(true);
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    expect(H.store.getConversation(conv.id)).toBeTruthy();

    // The dialog reads the preview again, the new file is in it, and the second confirmation goes through.
    const round2 = await H.sm.previewRemove(conv.id);
    expect(round2.worktree!.changedFiles).toEqual(['unreviewed.txt']);
    const result = await H.sm.remove(conv.id, { transcripts: true, worktree: { expected: lists(round2.worktree!) } });
    expect(result.worktreeRemoved).toBe(true);
    expect(fs.existsSync(cwd)).toBe(false);
  });

  it('refuses a removal whose worktree lists were never reviewed at all', async () => {
    const { conv, cwd } = await worktreeConversation('session/no-lists');
    await expect(H.sm.remove(conv.id, { transcripts: true, worktree: { expected: { changedFiles: 'all' as never, ignoredFiles: [] } } }))
      .rejects.toThrow(/needs the lists you reviewed/);
    expect(fs.existsSync(cwd)).toBe(true);
    expect(H.store.getConversation(conv.id)).toBeTruthy();
  });

  it('never removes a worktree MuxCode did not create: it is named in the preview and left on disk', async () => {
    const { conv, seg } = await worktreeConversation('session/tempo-import');
    const worktree = H.store.getConversation(conv.id)!.worktree!;
    H.store.updateConversation(conv.id, { worktree: { ...worktree, createdByApp: false } });

    const preview = await H.sm.previewRemove(conv.id);
    expect(preview.worktree).toBeUndefined();
    expect(preview.blocked).toEqual([
      { what: worktree.path, kind: 'worktree', reason: 'MuxCode did not create this worktree, so it is left exactly where it is.' },
    ]);

    const result = await H.sm.remove(conv.id, { transcripts: true, worktree: { expected: { changedFiles: [], ignoredFiles: [] } } });
    expect(result).toMatchObject({ removed: true, worktreeRemoved: false, blocked: preview.blocked });
    expect(fs.existsSync(worktree.path)).toBe(true);                            // §0: not ours, not touched
    expect(fs.existsSync(path.join(worktree.path, 'README.md'))).toBe(true);
    expect(fs.existsSync(seg.transcriptPath)).toBe(false);                      // the transcript still went
    expect(H.store.getConversation(conv.id)).toBeUndefined();
  });

  it('preview and remove agree about a worktree git cannot inspect: both leave it, neither forces it', async () => {
    const { conv, seg, cwd } = await worktreeConversation('session/damaged-git');
    fs.writeFileSync(path.join(cwd, '.git'), 'this is not a gitdir pointer\n');   // a damaged .git, or a stale index.lock

    const preview = await H.sm.previewRemove(conv.id);
    expect(preview.worktree).toBeUndefined();
    expect(preview.blocked).toHaveLength(1);
    expect(preview.blocked[0]).toMatchObject({ what: cwd, kind: 'worktree' });
    expect(preview.blocked[0]!.reason).toMatch(/cannot be inspected right now/);

    const result = await H.sm.remove(conv.id, { transcripts: true, worktree: { expected: { changedFiles: [], ignoredFiles: [] } } });
    expect(result.worktreeRemoved).toBe(false);
    expect(result.blocked).toEqual(preview.blocked);
    expect(fs.existsSync(cwd)).toBe(true);                                       // exactly what the preview promised
    expect(fs.existsSync(seg.transcriptPath)).toBe(false);
    expect(H.store.getConversation(conv.id)).toBeUndefined();
  });

  it('a transcript it cannot delete is named in the result, not swallowed, and the record still goes', async () => {
    if (process.getuid?.() === 0) return;                                        // root unlinks anything; the check is meaningless
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
    await H.sm.stop(conv.id);
    const seg = H.store.latestSegment(conv.id)!;
    const slugDir = path.dirname(seg.transcriptPath);
    const mode = fs.statSync(slugDir).mode;
    fs.chmodSync(slugDir, 0o500);                                                // readable, not writable: the unlink fails
    restore.push(() => fs.chmodSync(slugDir, mode));

    const result = await H.sm.remove(conv.id, { transcripts: true });

    expect(result.deleted).toEqual([]);
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0]).toMatchObject({ what: seg.transcriptPath, kind: 'transcript' });
    expect(result.blocked[0]!.reason).toMatch(/could not delete it/);
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);                        // the conversation really is still on disk
    expect(H.store.getConversation(conv.id)).toBeUndefined();                    // …and the record goes anyway (§5.8)
  });

  it('a session that is still starting does not keep the transcript that spawn is writing', async () => {
    H.extraEnv.FAKE_CLAUDE_INIT_DELAY_MS = '400';                               // the spawn sits in `initialize` for a while
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const projects = path.join(profileRoot(null), 'projects');
    const sending = H.sm.send(conv.id, 'Remember the codeword PAPAYA-42').catch(() => undefined);
    await H.waitFor(() => (H.state(conv.id)?.phase === 'starting' ? true : undefined), 'the spawn to reach starting');
    expect(H.store.getConversation(conv.id)!.segments).toEqual([]);              // nothing to plan from yet

    // Confirmed while the spawn is still in flight: the segment only reaches the store once `initialize` has returned.
    const result = await H.sm.remove(conv.id, { transcripts: true });
    await sending;

    const named = [...result.deleted, ...result.blocked.map((b) => b.what)];
    expect(named.some((p) => p.endsWith('.jsonl'))).toBe(true);                  // the starting spawn's transcript was seen at all
    const left = fs.existsSync(projects)
      ? fs.readdirSync(projects).flatMap((slug) => fs.readdirSync(path.join(projects, slug)).filter((n) => n.endsWith('.jsonl')))
      : [];
    expect(left).toEqual([]);                                                    // `claude --resume` has nothing left to open
    expect(H.store.getConversation(conv.id)).toBeUndefined();
  });

  it('without options changes nothing on disk, exactly as before — and an empty options object is the same thing', async () => {
    const a = await worktreeConversation('session/keep-it');
    const sidecarA = writeSidecar(a.seg.transcriptPath);
    const b = await worktreeConversation('session/keep-it-too');
    const sidecarB = writeSidecar(b.seg.transcriptPath);

    // Two live records, so `{}` is really exercised against one the app still has — not against an id it has already forgotten.
    expect(await H.sm.remove(a.conv.id)).toEqual({ removed: true, deleted: [], worktreeRemoved: false, blocked: [] });
    expect(await H.sm.remove(b.conv.id, {})).toEqual({ removed: true, deleted: [], worktreeRemoved: false, blocked: [] });

    for (const [seg, sidecar, cwd] of [[a.seg, sidecarA, a.cwd], [b.seg, sidecarB, b.cwd]] as const) {
      expect(fs.existsSync(seg.transcriptPath)).toBe(true);
      expect(fs.existsSync(sidecar)).toBe(true);
      expect(fs.existsSync(cwd)).toBe(true);
    }
    expect(H.store.getConversation(a.conv.id)).toBeUndefined();
    expect(H.store.getConversation(b.conv.id)).toBeUndefined();
  });
});

describe('sessionFootprint', () => {
  it('lists the tmp mirror and refuses to follow a symlink out of the profile', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.stop(conv.id);
    const seg = H.store.latestSegment(conv.id)!;
    const sid = path.basename(seg.transcriptPath, '.jsonl');
    const slug = path.basename(path.dirname(seg.transcriptPath));
    const root = profileRoot(null);

    // `<tmpdir>/claude-<uid>/<slug>/<sid>` (TF 3.7), against a root inside this test's own temp dir.
    const tmpRoot = H.h.path('claude-tmp-mirror');
    const mirror = path.join(tmpRoot, slug, sid);
    fs.mkdirSync(mirror, { recursive: true });
    fs.writeFileSync(path.join(mirror, 'mirror.jsonl'), '{}\n');
    // A `<sid>.cast` that is a symlink to something outside the profile: the CLI's own sweep skips symlinks, and so does MuxCode.
    const outside = H.h.path('not-the-sessions-file.cast');
    fs.writeFileSync(outside, 'someone else\n');
    const link = path.join(path.dirname(seg.transcriptPath), `${sid}.cast`);
    fs.symlinkSync(outside, link);

    const found = await sessionFootprint(seg.transcriptPath, root, tmpRoot);
    expect(found.entries.map((e) => e.path)).toContain(mirror);
    expect(found.entries.map((e) => e.path)).not.toContain(link);
    expect(found.blocked).toEqual([
      { what: link, kind: 'other', reason: 'It is a symbolic link, and MuxCode never follows one out of the profile to delete what it points at.' },
    ]);
    expect(fs.existsSync(outside)).toBe(true);
  });

  it('keys the tmp mirror by uid, and has none where the platform has no uid', () => {
    expect(tmpMirrorRoot('/tmp', 501)).toBe(path.join('/tmp', 'claude-501'));
    expect(tmpMirrorRoot('/tmp', undefined)).toBeUndefined();
    expect(tmpMirrorRoot('/tmp', -1)).toBeUndefined();
  });
});
