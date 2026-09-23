// Adversarial review tests for sessions/ConversationStore.ts (renderer-supplied patches, idempotent endSegment, monotonic
// segment index, cascade + orphans, atomic persistence).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Conversation, Project, WorktreeInfo } from '@shared/models';
import { ConversationStore, type NewSegmentInput } from '../../../../src/main/sessions/ConversationStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

let root: string;
let userData: string;
let clock: number;
let seq: number;
const stores: ConversationStore[] = [];
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

function makeStore(): ConversationStore {
  const s = new ConversationStore({ dir: userData, debounceMs: 5, now: () => clock, newId: () => `id-${++seq}` });
  stores.push(s);
  return s;
}

function mkProjectDir(name: string): string {
  const p = path.join(root, 'Projects', name);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

const segment = (o: Partial<NewSegmentInput> = {}): NewSegmentInput => ({
  accountId: 'acc-claude', configDir: null, claudeSessionId: 'sid-1', transcriptPath: '/Users/alex/.claude/projects/-Users-alex-Projects-harbor/sid-1.jsonl',
  startedAt: clock, ...o,
});

beforeEach(() => {
  root = makeTempDir('muxcode-convstore-adv-');
  userData = path.join(root, 'userData');
  clock = 1_000;
  seq = 0;
});

afterEach(async () => {
  try {
    fs.chmodSync(userData, 0o755);
  } catch {
    /* not created */
  }
  for (const s of stores.splice(0)) await s.flush().catch(() => undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

describe('renderer-supplied project patches (projects.update)', () => {
  let store: ConversationStore;
  let harbor: Project;
  beforeEach(async () => {
    store = makeStore();
    await store.load();
    harbor = await store.addProject(mkProjectDir('harbor'));
  });

  it('never changes path, id or addedAt (the IPC cwd guard trusts Project.path)', () => {
    const hostile = { path: '/', id: 'hijacked', addedAt: 0, name: 'Harbor', extra: 'x' } as unknown as Parameters<ConversationStore['updateProject']>[1];
    const u = store.updateProject(harbor.id, hostile);
    expect(u).toEqual({ ...harbor, name: 'Harbor' });
    expect(store.findProjectByPath('/')).toBeUndefined();
    expect(store.getProject('hijacked')).toBeUndefined();
    expect('extra' in store.getProject(harbor.id)!).toBe(false);
  });

  it('ignores values of the wrong type; null clears optional fields; non-object patches are no-ops', () => {
    store.updateProject(harbor.id, { defaultAccountId: 'acc-claude-work', allowedAccountIds: ['acc-claude-work'], lastOpenedAt: 5_000 });
    const bad = { name: 42, defaultAccountId: 7, allowedAccountIds: 'acc-claude', lastOpenedAt: 'soon' } as unknown as Parameters<ConversationStore['updateProject']>[1];
    expect(store.updateProject(harbor.id, bad)).toMatchObject({ name: 'harbor', defaultAccountId: 'acc-claude-work', allowedAccountIds: ['acc-claude-work'], lastOpenedAt: 5_000 });
    expect(store.updateProject(harbor.id, { allowedAccountIds: ['acc-claude', 5, '', null] as unknown as string[] }).allowedAccountIds).toEqual(['acc-claude']);
    expect(store.updateProject(harbor.id, { lastOpenedAt: Number.NaN }).lastOpenedAt).toBe(5_000);
    const cleared = store.updateProject(harbor.id, { defaultAccountId: null, allowedAccountIds: null, lastOpenedAt: null } as unknown as Parameters<ConversationStore['updateProject']>[1]);
    expect(cleared).toEqual({ id: harbor.id, path: harbor.path, name: 'harbor', addedAt: harbor.addedAt });
    expect(store.updateProject(harbor.id, null as unknown as Parameters<ConversationStore['updateProject']>[1])).toEqual(cleared);
  });

  it('addProject rejects relative and empty paths, which would resolve against the main process cwd', async () => {
    for (const p of ['', '.', '..', 'Projects/harbor']) {
      await expect(store.addProject(p), JSON.stringify(p)).rejects.toThrow(/absolute/);
    }
    await expect(store.addProject(undefined as unknown as string)).rejects.toThrow(/absolute/);
    expect(store.listProjects()).toHaveLength(1);
  });

  it('concurrent adds of different folders get distinct ids and one event each', async () => {
    const events: Project[][] = [];
    store.on('projects', (p: Project[]) => events.push(p));
    const dirs = ['tempo', 'lumen-studio', 'nimbus-api'].map(mkProjectDir);
    const added = await Promise.all([...dirs, ...dirs].map((d) => store.addProject(d)));
    expect(new Set(added.map((p) => p.id)).size).toBe(3);
    expect(store.listProjects()).toHaveLength(4);
    expect(events).toHaveLength(3);
  });
});

describe('conversation patches', () => {
  let store: ConversationStore;
  let harbor: Project;
  beforeEach(async () => {
    store = makeStore();
    await store.load();
    harbor = await store.addProject(mkProjectDir('harbor'));
  });

  it('ignores cwd, ids, segments and timestamps; rejects a malformed worktree without moving cwd', () => {
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    store.appendSegment(c.id, segment());
    const hostile = {
      cwd: '/', id: 'x', projectId: 'other', segments: [], createdAt: 0, origin: 'imported',
      worktree: { path: 'relative/path', branch: 'b', baseBranch: 'main', createdByApp: true },
    } as unknown as Parameters<ConversationStore['updateConversation']>[1];
    clock = 2_000;
    const u = store.updateConversation(c.id, hostile);
    expect(u).toMatchObject({ id: c.id, projectId: harbor.id, cwd: harbor.path, createdAt: 1_000, origin: 'app', updatedAt: 2_000 });
    expect(u.segments).toHaveLength(1);
    expect('worktree' in u).toBe(false);
    for (const wt of [{ path: '/abs', branch: 1, baseBranch: 'main', createdByApp: true }, { path: '/abs', branch: 'b', baseBranch: 'main' }, 'nope']) {
      expect(store.updateConversation(c.id, { worktree: wt as unknown as WorktreeInfo }).cwd).toBe(harbor.path);
    }
  });

  it('null permissionMode/title are ignored; null model clears; archived must be boolean', () => {
    const c = store.createConversation({ projectId: harbor.id, model: 'opus', permissionMode: 'plan', origin: 'app' });
    const u = store.updateConversation(c.id, { permissionMode: null, title: null, model: null, archived: 'yes' } as unknown as Parameters<ConversationStore['updateConversation']>[1]);
    expect(u.permissionMode).toBe('plan');
    expect(u.title).toBe('New session');
    expect('model' in u).toBe(false);
    expect('archived' in u).toBe(false);
    expect(store.updateConversation(c.id, { title: 'Carer\r\n\thome' }).title).toBe('Carer home');
  });

  it('archivedAt: only a usable instant is stored, and anything else clears it', () => {
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const patch = (archivedAt: unknown) =>
      store.updateConversation(c.id, { archived: true, archivedAt } as unknown as Parameters<ConversationStore['updateConversation']>[1]);
    for (const bad of ['soon', -1, 0, Number.NaN, Number.POSITIVE_INFINITY, null, {}, []]) {
      expect('archivedAt' in patch(bad)).toBe(false);
    }
    expect(patch(9_000).archivedAt).toBe(9_000);
    // Restoring clears it again rather than leaving a stale instant on a session that is back in the list.
    const back = store.unarchiveConversation(c.id);
    expect('archived' in back).toBe(false);
    expect('archivedAt' in back).toBe(false);
  });

  it('a worktree object passed in is copied, not aliased', () => {
    const wt: WorktreeInfo = { path: '/Users/alex/.muxcode/worktrees/harbor/session-x', branch: 'session/x', baseBranch: 'main', createdByApp: true };
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    store.updateConversation(c.id, { worktree: { ...wt, extra: 'dropped' } as WorktreeInfo });
    expect(store.getConversation(c.id)!.worktree).toEqual(wt);
    store.updateConversation(c.id, { worktree: wt });
    wt.path = '/';
    expect(store.getConversation(c.id)!.worktree!.path).toBe('/Users/alex/.muxcode/worktrees/harbor/session-x');
    expect(store.getConversation(c.id)!.cwd).toBe('/Users/alex/.muxcode/worktrees/harbor/session-x');
  });
});

describe('segments', () => {
  it('endSegment is idempotent: first reason and time win, no event, no updatedAt bump, persisted', async () => {
    const store = makeStore();
    await store.load();
    const harbor = await store.addProject(mkProjectDir('harbor'));
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const s = store.appendSegment(c.id, segment());
    clock = 5_000;
    store.endSegment(c.id, s.id, 'limit_week');
    const events: Conversation[] = [];
    store.on('conversation', (x: Conversation) => events.push(x));
    clock = 9_000;
    expect(store.endSegment(c.id, s.id, 'closed')).toMatchObject({ endedAt: 5_000, endReason: 'limit_week' });
    expect(store.endSegment(c.id, s.id, 'manual', 7_000)).toMatchObject({ endedAt: 5_000, endReason: 'limit_week' });
    expect(events).toEqual([]);
    expect(store.getConversation(c.id)!.updatedAt).toBe(5_000);
    // Unknown ids still throw.
    expect(() => store.endSegment(c.id, 'nope', 'closed')).toThrow(/Unknown segment/);
    expect(() => store.endSegment('nope', s.id, 'closed')).toThrow(/Unknown conversation/);
    // A non-finite `at` falls back to now.
    const s2 = store.appendSegment(c.id, segment({ claudeSessionId: 'sid-2' }));
    expect(store.endSegment(c.id, s2.id, 'manual', Number.NaN).endedAt).toBe(9_000);
    // Deliberate correction goes through updateSegment.
    expect(store.updateSegment(c.id, s.id, { endReason: 'limit_5h' }).endReason).toBe('limit_5h');

    await store.flush();
    const reloaded = makeStore();
    await reloaded.load();
    expect(reloaded.getConversation(c.id)!.segments.map((x) => [x.index, x.endReason, x.endedAt])).toEqual([[0, 'limit_5h', 5_000], [1, 'manual', 9_000]]);
  });

  it('indexes stay monotonic across reloads, unsorted files and gaps; ids are never reused', async () => {
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: 'p1', path: '/Users/alex/Projects/harbor', name: 'harbor', addedAt: 1 }] }));
    const seg = (id: string, index: number) => ({ ...segment({ claudeSessionId: `sid-${id}` }), id, index });
    fs.writeFileSync(path.join(userData, 'conversations.json'), JSON.stringify({
      version: 1,
      conversations: [{ id: 'c1', projectId: 'p1', title: 'Harbor', cwd: '/Users/alex/Projects/harbor', createdAt: 1, updatedAt: 1, permissionMode: 'default', origin: 'app',
        segments: [seg('s3', 3), seg('s0', 0), seg('bad', 'x' as unknown as number)] }],
    }));
    const store = makeStore();
    await store.load();
    expect(store.getConversation('c1')!.segments.map((s) => s.index)).toEqual([0, 3]);
    expect(store.latestSegment('c1')!.id).toBe('s3');
    const next = store.appendSegment('c1', segment({ claudeSessionId: 'sid-new' }));
    expect(next.index).toBe(4);
    expect(store.latestSegment('c1')!.id).toBe(next.id);
    expect(store.currentAccountId('c1')).toBe('acc-claude');
  });

  it('appendSegment ignores id/index smuggled in the input', async () => {
    const store = makeStore();
    await store.load();
    const harbor = await store.addProject(mkProjectDir('harbor'));
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const s = store.appendSegment(c.id, { ...segment(), id: 'mine', index: 99 } as unknown as NewSegmentInput);
    expect(s.id).not.toBe('mine');
    expect(s.index).toBe(0);
  });
});

describe('cascade, orphans and duplicates', () => {
  it('removeProject cascade survives a reload; transcripts are not touched', async () => {
    const store = makeStore();
    await store.load();
    const transcript = path.join(root, 'profile', 'sid-1.jsonl');
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, '{"type":"user"}\n');
    const harbor = await store.addProject(mkProjectDir('harbor'));
    const tempo = await store.addProject(mkProjectDir('tempo'));
    const c1 = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    store.appendSegment(c1.id, segment({ transcriptPath: transcript }));
    const c2 = store.createConversation({ projectId: tempo.id, permissionMode: 'default', origin: 'app' });
    await store.flush();
    store.removeProject(harbor.id);
    await store.flush();
    const reloaded = makeStore();
    await reloaded.load();
    expect(reloaded.listProjects().map((p) => p.id)).toEqual([tempo.id]);
    expect(reloaded.listAllConversations({ includeArchived: true }).map((c) => c.id)).toEqual([c2.id]);
    expect(reloaded.getConversation(c1.id)).toBeUndefined();
    expect(fs.readFileSync(transcript, 'utf8')).toBe('{"type":"user"}\n');
  });

  it('hides orphan conversations (crash between the two writes) from lists and session-id links, but keeps them on disk', async () => {
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: 'p1', path: '/Users/alex/Projects/tempo', name: 'tempo', addedAt: 1 }] }));
    const conv = (id: string, projectId: string, sid: string) => ({ id, projectId, title: id, cwd: '/Users/alex/Projects/tempo', createdAt: 1, updatedAt: 1,
      permissionMode: 'default', origin: 'app', segments: [{ ...segment({ claudeSessionId: sid }), id: `${id}-s0`, index: 0 }] });
    fs.writeFileSync(path.join(userData, 'conversations.json'), JSON.stringify({
      version: 1, conversations: [conv('kept', 'p1', 'sid-kept'), conv('orphan', 'gone', 'sid-orphan'), conv('kept', 'p1', 'sid-dup')],
    }));
    const store = makeStore();
    await store.load();
    expect(store.listAllConversations({ includeArchived: true }).map((c) => c.id)).toEqual(['kept']);
    // …but a protective check must see them: conversations.remove refuses to unlink a transcript any record still lists, and an
    // orphan is a record the app can still open, resume and remove (getConversation does not filter either).
    expect(store.everyConversation().map((c) => c.id)).toEqual(['kept', 'orphan']);
    expect(store.getConversation('orphan')!.segments[0].claudeSessionId).toBe('sid-orphan');
    expect(store.getConversation('kept')!.segments[0].claudeSessionId).toBe('sid-kept');   // duplicate id: first wins
    expect(store.findBySessionId('sid-orphan')).toBeUndefined();
    expect(store.findBySessionId('sid-kept')!.conversation.id).toBe('kept');
    store.renameConversation('kept', 'Tempo release');
    await store.flush();
    const onDisk = JSON.parse(fs.readFileSync(path.join(userData, 'conversations.json'), 'utf8'));
    expect(onDisk.conversations.map((c: Conversation) => c.id)).toEqual(['kept', 'orphan']);
  });
});

describe('persistence', () => {
  it('writes atomically: valid JSON, 0600, no temp files left, last state wins after many rapid changes', async () => {
    const store = makeStore();
    await store.load();
    const harbor = await store.addProject(mkProjectDir('harbor'));
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const flushes: Promise<void>[] = [];
    for (let i = 0; i < 200; i++) {
      clock += 1;
      store.renameConversation(c.id, `Title ${i}`);
      if (i % 37 === 0) flushes.push(store.flush());
    }
    await Promise.all(flushes);
    await store.flush();
    for (const f of ['projects.json', 'conversations.json']) {
      const file = path.join(userData, f);
      expect(() => JSON.parse(fs.readFileSync(file, 'utf8'))).not.toThrow();
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(fs.readdirSync(userData).filter((f) => f.includes('.tmp-'))).toEqual([]);
    const reloaded = makeStore();
    await reloaded.load();
    expect(reloaded.getConversation(c.id)!.title).toBe('Title 199');
  });

  it.skipIf(isRoot)('a failed write keeps the old file intact and the change pending until a later flush succeeds', async () => {
    const store = makeStore();
    await store.load();
    const harbor = await store.addProject(mkProjectDir('harbor'));
    await store.flush();
    const before = fs.readFileSync(path.join(userData, 'projects.json'), 'utf8');
    fs.chmodSync(userData, 0o555);
    store.updateProject(harbor.id, { name: 'Harbor' });
    await expect(store.flush()).rejects.toThrow();
    expect(fs.readFileSync(path.join(userData, 'projects.json'), 'utf8')).toBe(before);
    fs.chmodSync(userData, 0o755);
    await store.flush();
    const reloaded = makeStore();
    await reloaded.load();
    expect(reloaded.getProject(harbor.id)!.name).toBe('Harbor');
  });
});
