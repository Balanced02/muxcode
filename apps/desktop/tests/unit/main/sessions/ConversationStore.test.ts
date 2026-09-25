import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Conversation, Project, WorktreeInfo } from '@shared/models';
import { ConversationStore, DEFAULT_CONVERSATION_TITLE, type NewSegmentInput } from '../../../../src/main/sessions/ConversationStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

let root: string;       // temp dir holding userData + real project folders
let userData: string;
let clock: number;
let seq: number;
const stores: ConversationStore[] = [];

function makeStore(o: { realpath?: (p: string) => Promise<string> } = {}): ConversationStore {
  const s = new ConversationStore({ dir: userData, debounceMs: 5, now: () => clock, newId: () => `id-${++seq}`, ...o });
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
  root = makeTempDir('muxcode-convstore-');
  userData = path.join(root, 'userData');
  clock = 1_000;
  seq = 0;
});

afterEach(async () => {
  for (const s of stores.splice(0)) await s.flush().catch(() => undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

describe('ConversationStore projects', () => {
  it('adds by realpath, dedupes (also through a symlink and concurrently), names by basename and emits', async () => {
    const store = makeStore();
    await store.load();
    const events: Project[][] = [];
    store.on('projects', (p: Project[]) => events.push(p));
    const harbor = mkProjectDir('harbor');
    const link = path.join(root, 'harbor-link');
    fs.symlinkSync(harbor, link);

    const [a, b] = await Promise.all([store.addProject(harbor), store.addProject(link)]);
    clock = 2_000;
    expect(a).toEqual({ id: 'id-1', path: harbor, name: 'harbor', addedAt: 1_000, lastOpenedAt: 1_000 });
    expect(b).toEqual(a);
    expect(await store.addProject(`${harbor}/`)).toEqual(a);
    expect(store.listProjects()).toEqual([a]);
    expect(events).toEqual([[a]]);
    expect(store.findProjectByPath(harbor)).toEqual(a);
    expect(store.findProjectByPath(link)).toBeUndefined();
    expect(store.getProject('id-1')).toEqual(a);
    expect(store.getProject('nope')).toBeUndefined();
  });

  it('rejects missing paths and files', async () => {
    const store = makeStore();
    await store.load();
    await expect(store.addProject(path.join(root, 'missing'))).rejects.toThrow();
    const file = path.join(root, 'file.txt');
    fs.writeFileSync(file, 'x');
    await expect(store.addProject(file)).rejects.toThrow(/folder/);
    expect(store.listProjects()).toEqual([]);
  });

  it('uses an injected realpath', async () => {
    const store = makeStore({ realpath: async (p) => p.replace('/link/', '/Projects/') });
    await store.load();
    const p = await store.addProject('/Users/alex/link/tempo');
    expect(p.path).toBe('/Users/alex/Projects/tempo');
    expect(p.name).toBe('tempo');
  });

  it('updates (lastOpenedAt, policy, clearing with undefined), ignores a blank name, removes with conversations', async () => {
    const store = makeStore();
    await store.load();
    const p = await store.addProject(mkProjectDir('Lumen Studio'));
    expect(p.name).toBe('Lumen Studio');
    const events: Project[][] = [];
    store.on('projects', (list: Project[]) => events.push(list));

    let u = store.updateProject(p.id, { name: '  Lumen  ', defaultAccountId: 'acc-claude-work', allowedAccountIds: ['acc-claude-work'], lastOpenedAt: 5_000 });
    expect(u).toMatchObject({ name: 'Lumen', defaultAccountId: 'acc-claude-work', allowedAccountIds: ['acc-claude-work'], lastOpenedAt: 5_000 });
    u = store.updateProject(p.id, { name: '   ', allowedAccountIds: undefined });
    expect(u.name).toBe('Lumen');
    expect('allowedAccountIds' in u).toBe(false);
    expect(u.defaultAccountId).toBe('acc-claude-work');
    expect(events).toHaveLength(2);
    expect(() => store.updateProject('nope', { name: 'x' })).toThrow(/Unknown project/);

    // Returned objects are copies.
    u.name = 'mutated';
    store.listProjects()[0].name = 'mutated';
    expect(store.getProject(p.id)!.name).toBe('Lumen');

    const other = await store.addProject(mkProjectDir('tempo'));
    const c1 = store.createConversation({ projectId: p.id, permissionMode: 'default', origin: 'app' });
    const c2 = store.createConversation({ projectId: other.id, permissionMode: 'default', origin: 'app' });
    store.removeProject(p.id);
    store.removeProject('nope');
    expect(store.listProjects().map((x) => x.id)).toEqual([other.id]);
    expect(store.getConversation(c1.id)).toBeUndefined();
    expect(store.getConversation(c2.id)).toBeDefined();
  });
});

describe('ConversationStore conversations and segments', () => {
  let store: ConversationStore;
  let harbor: Project;

  beforeEach(async () => {
    store = makeStore();
    await store.load();
    harbor = await store.addProject(mkProjectDir('harbor'));
  });

  it('creates with defaults (no segments), lists newest first, filters archived, emits copies', () => {
    const seen: Conversation[] = [];
    store.on('conversation', (c: Conversation) => seen.push(c));
    clock = 2_000;
    const a = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    expect(a).toEqual({
      id: 'id-2', projectId: harbor.id, title: DEFAULT_CONVERSATION_TITLE, cwd: harbor.path, createdAt: 2_000, updatedAt: 2_000,
      permissionMode: 'default', segments: [], origin: 'app',
    });
    clock = 3_000;
    const b = store.createConversation({
      projectId: harbor.id, title: '  Carer\nhome  ', model: 'opus', permissionMode: 'acceptEdits', origin: 'imported', initialAccountId: 'acc-claude-work',
    });
    expect(b).toMatchObject({ title: 'Carer home', model: 'opus', permissionMode: 'acceptEdits', origin: 'imported', initialAccountId: 'acc-claude-work' });
    expect(seen.map((c) => c.id)).toEqual([a.id, b.id]);
    seen[0].title = 'mutated';
    expect(store.getConversation(a.id)!.title).toBe(DEFAULT_CONVERSATION_TITLE);

    expect(store.listConversations(harbor.id).map((c) => c.id)).toEqual([b.id, a.id]);
    clock = 4_000;
    store.renameConversation(a.id, 'Availability sync');
    expect(store.listAllConversations().map((c) => c.id)).toEqual([a.id, b.id]);
    clock = 5_000;
    expect(store.archiveConversation(b.id)).toMatchObject({ archived: true, archivedAt: 5_000, updatedAt: 5_000 });
    expect(store.listConversations(harbor.id).map((c) => c.id)).toEqual([a.id]);
    expect(store.listConversations(harbor.id, { includeArchived: true }).map((c) => c.id)).toEqual([b.id, a.id]);
    expect(store.listAllConversations({ includeArchived: true })).toHaveLength(2);
    expect(store.listConversations('other-project')).toEqual([]);

    expect(() => store.createConversation({ projectId: 'nope', permissionMode: 'default', origin: 'app' })).toThrow(/Unknown project/);
    expect(() => store.renameConversation(a.id, ' \n ')).toThrow();
    expect(() => store.renameConversation('nope', 'x')).toThrow(/Unknown conversation/);
  });

  it('archive and unarchive: the way back, and "not archived" is the key absent', () => {
    clock = 1_000;
    const a = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', title: 'Availability sync' });
    const b = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', title: 'Carer home' });

    clock = 2_000;
    store.archiveConversation(a.id);
    clock = 3_000;
    store.archiveConversation(b.id);
    // Newest archivedAt first, which is not the same order as updatedAt once a restored session is used again.
    expect(store.listArchivedConversations().map((c) => c.title)).toEqual(['Carer home', 'Availability sync']);
    expect(store.listConversations(harbor.id)).toEqual([]);

    clock = 4_000;
    const back = store.unarchiveConversation(a.id);
    // Both keys are gone, not set to false: a restored record must be byte-identical to one that was never archived.
    expect('archived' in back).toBe(false);
    expect('archivedAt' in back).toBe(false);
    expect(store.listConversations(harbor.id).map((c) => c.id)).toEqual([a.id]);
    expect(store.listArchivedConversations().map((c) => c.title)).toEqual(['Carer home']);

    expect(() => store.unarchiveConversation('nope')).toThrow(/Unknown conversation/);
  });

  it('archivedAt survives a reload, and a legacy record is normalised on load', async () => {
    clock = 1_000;
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', title: 'Carer home' });
    clock = 7_000;
    store.archiveConversation(c.id);
    await store.flush();

    // A file written before archivedAt existed: `archived: true` with no instant, and a `false` that must not survive as a hiding flag.
    const file = path.join(userData, 'conversations.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete raw.conversations[0].archivedAt;
    raw.conversations.push({ ...raw.conversations[0], id: 'legacy-false', title: 'Never archived', archived: false, archivedAt: 12 });
    fs.writeFileSync(file, JSON.stringify(raw));

    const reloaded = makeStore();
    await reloaded.load();
    const archived = reloaded.listArchivedConversations();
    expect(archived.map((x) => x.title)).toEqual(['Carer home']);
    expect(archived[0].archivedAt).toBe(archived[0].updatedAt);   // backfilled from the last write, never left as 1970
    const legacy = reloaded.getConversation('legacy-false')!;
    expect('archived' in legacy).toBe(false);
    expect('archivedAt' in legacy).toBe(false);                   // an archivedAt with no `archived: true` beside it goes too
  });

  it('worktree: cwd follows the worktree on create, set and clear', () => {
    const wt: WorktreeInfo = { path: '/Users/alex/.muxcode/worktrees/harbor/session-availability-sync', branch: 'session/availability-sync', baseBranch: 'main', createdByApp: true };
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', worktree: wt });
    expect(c.cwd).toBe(wt.path);
    expect(c.worktree).toEqual(wt);
    const plain = store.createConversation({ projectId: harbor.id, cwd: `${harbor.path}/packages/api`, permissionMode: 'plan', origin: 'app' });
    expect(plain.cwd).toBe(`${harbor.path}/packages/api`);

    clock = 9_000;
    const cleared = store.updateConversation(c.id, { worktree: undefined });
    expect('worktree' in cleared).toBe(false);
    expect(cleared.cwd).toBe(harbor.path);
    expect(cleared.updatedAt).toBe(9_000);
    const set = store.updateConversation(plain.id, { worktree: { ...wt, branch: 'session/other', path: '/Users/alex/.muxcode/worktrees/harbor/session-other' } });
    expect(set.cwd).toBe('/Users/alex/.muxcode/worktrees/harbor/session-other');
  });

  it('patch semantics: undefined clears optional fields; title/permissionMode cannot be cleared', () => {
    const c = store.createConversation({ projectId: harbor.id, model: 'sonnet', permissionMode: 'plan', origin: 'app', initialAccountId: 'acc-claude' });
    const u = store.updateConversation(c.id, { model: undefined, initialAccountId: undefined, title: undefined, permissionMode: undefined, archived: false });
    expect(u).toMatchObject({ title: DEFAULT_CONVERSATION_TITLE, permissionMode: 'plan', archived: false });
    expect('model' in u).toBe(false);
    expect('initialAccountId' in u).toBe(false);
  });

  it('segments: append with next index, update, end, latest, findBySessionId, currentAccountId fallbacks', () => {
    store.updateProject(harbor.id, { defaultAccountId: 'acc-project-default' });
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    expect(store.latestSegment(c.id)).toBeUndefined();
    expect(store.currentAccountId(c.id)).toBe('acc-project-default');
    store.updateConversation(c.id, { initialAccountId: 'acc-claude' });
    expect(store.currentAccountId(c.id)).toBe('acc-claude');

    const events: Conversation[] = [];
    store.on('conversation', (x: Conversation) => events.push(x));
    clock = 10_000;
    const s0 = store.appendSegment(c.id, segment({ endReason: undefined }));
    expect(s0).toEqual({ ...segment(), id: expect.any(String), index: 0 });
    expect('endReason' in s0).toBe(false);
    expect(store.currentAccountId(c.id)).toBe('acc-claude');

    clock = 11_000;
    const ended = store.endSegment(c.id, s0.id, 'limit_5h');
    expect(ended).toMatchObject({ endedAt: 11_000, endReason: 'limit_5h' });
    // Idempotent: a second end (e.g. the process exit after a limit) keeps the first reason and time.
    expect(store.endSegment(c.id, s0.id, 'closed', 10_500)).toMatchObject({ endedAt: 11_000, endReason: 'limit_5h' });

    const s1 = store.appendSegment(c.id, segment({
      accountId: 'acc-claude-work', configDir: '/Users/alex/.claude-work', claudeSessionId: 'sid-2', forkedFromSegmentId: s0.id, handoffMode: 'full_history',
      transcriptPath: '/Users/alex/.claude-work/projects/-Users-alex-Projects-harbor/sid-2.jsonl',
    }));
    expect(s1.index).toBe(1);
    expect(s1.handoffMode).toBe('full_history');
    expect(store.latestSegment(c.id)).toEqual(s1);
    expect(store.currentAccountId(c.id)).toBe('acc-claude-work');

    const upd = store.updateSegment(c.id, s1.id, { firstTurnCacheCreationTokens: 9485, handoffMode: undefined, ...({ id: 'hijack', index: 7 } as object) });
    expect(upd).toMatchObject({ id: s1.id, index: 1, firstTurnCacheCreationTokens: 9485 });
    expect('handoffMode' in upd).toBe(false);

    expect(store.findBySessionId('sid-2')).toEqual({ conversation: store.getConversation(c.id), segment: upd });
    expect(store.findBySessionId('sid-1')!.segment.id).toBe(s0.id);
    expect(store.findBySessionId('nope')).toBeUndefined();
    store.archiveConversation(c.id);
    expect(store.findBySessionId('sid-2')!.conversation.id).toBe(c.id);

    expect(events.length).toBe(5);
    expect(events.at(-1)!.segments).toHaveLength(2);
    expect(() => store.updateSegment(c.id, 'nope', {})).toThrow(/Unknown segment/);
    expect(() => store.appendSegment('nope', segment())).toThrow(/Unknown conversation/);
    expect(store.currentAccountId('nope')).toBeUndefined();
    expect(store.latestSegment('nope')).toBeUndefined();
  });
});

describe('ConversationStore persistence', () => {
  it('writes both files (debounced) and reloads everything', async () => {
    const store = makeStore();
    await store.load();
    const harbor = await store.addProject(mkProjectDir('harbor'));
    store.updateProject(harbor.id, { lastOpenedAt: 7_000 });
    const wt: WorktreeInfo = { path: '/Users/alex/.muxcode/worktrees/harbor/session-x', branch: 'session/x', baseBranch: 'main', createdByApp: true };
    const c = store.createConversation({ projectId: harbor.id, title: 'Carer home', permissionMode: 'default', origin: 'app', worktree: wt });
    const s = store.appendSegment(c.id, segment({ handoffMode: 'summary' }));
    store.endSegment(c.id, s.id, 'closed', 8_000);

    // Debounced save lands without an explicit flush. Polled rather than a fixed 60 ms, which a loaded machine (the full suite) can
    // spend before the atomic writes finish.
    await vi.waitFor(() => {
      expect(fs.existsSync(path.join(userData, 'projects.json'))).toBe(true);
      expect(fs.existsSync(path.join(userData, 'conversations.json'))).toBe(true);
    }, { timeout: 5_000, interval: 10 });
    await store.flush();

    const reloaded = makeStore();
    await reloaded.load();
    expect(reloaded.listProjects()).toEqual(store.listProjects());
    expect(reloaded.getConversation(c.id)).toEqual(store.getConversation(c.id));
    expect(reloaded.getConversation(c.id)!.worktree).toEqual(wt);
    expect(reloaded.latestSegment(c.id)).toMatchObject({ handoffMode: 'summary', endReason: 'closed', endedAt: 8_000 });
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'conversations.json'), 'utf8')).version).toBe(1);
  });

  it('tolerates missing, malformed and partly invalid files', async () => {
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'projects.json'), JSON.stringify({
      version: 1, projects: [{ id: 'p1', path: '/Users/alex/Projects/nimbus-api' }, { id: 5 }, null, { id: 'p2', path: '/Users/alex/Projects/tempo', name: 'Tempo', addedAt: 3 }],
    }));
    fs.writeFileSync(path.join(userData, 'conversations.json'), '{broken');
    const store = makeStore();
    await store.load();
    expect(store.listProjects()).toEqual([
      { id: 'p1', path: '/Users/alex/Projects/nimbus-api', name: 'nimbus-api', addedAt: 0 },
      { id: 'p2', path: '/Users/alex/Projects/tempo', name: 'Tempo', addedAt: 3 },
    ]);
    expect(store.listAllConversations({ includeArchived: true })).toEqual([]);
    expect(fs.readdirSync(userData).some((f) => f.startsWith('conversations.json.corrupt-'))).toBe(true);

    const fresh = new ConversationStore({ dir: path.join(root, 'empty') });
    stores.push(fresh);
    await fresh.load();
    expect(fresh.listProjects()).toEqual([]);
  });
});

describe('ConversationStore.removeConversation (conversations.remove)', () => {
  it('drops only the app record and its segments, persists it, and throws for an unknown id', async () => {
    const store = makeStore();
    await store.load();
    const project = await store.addProject(mkProjectDir('harbor'));
    const keep = store.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app' });
    const gone = store.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app' });
    store.appendSegment(gone.id, segment());
    const events: unknown[] = [];
    store.on('conversation', (c) => events.push(c));
    store.removeConversation(gone.id);
    expect(store.getConversation(gone.id)).toBeUndefined();
    expect(store.findBySessionId('sid-1')).toBeUndefined();
    expect(store.listConversations(project.id).map((c) => c.id)).toEqual([keep.id]);
    expect(events).toEqual([]);
    expect(() => store.removeConversation(gone.id)).toThrow(/Unknown conversation/);
    await store.flush();
    const reloaded = makeStore();
    await reloaded.load();
    expect(reloaded.listAllConversations({ includeArchived: true }).map((c) => c.id)).toEqual([keep.id]);
  });
});

describe('Claude in Chrome per session (TF 5.13)', () => {
  it('stores only true: set at creation, turned on and off by a patch, dropped from a loaded record when not true', async () => {
    const dir = mkProjectDir('harbor');
    const s = makeStore();
    await s.load();
    const project = await s.addProject(dir);
    const on = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', chrome: true });
    const off = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', chrome: false });
    expect(on.chrome).toBe(true);
    expect('chrome' in off).toBe(false);
    expect(s.updateConversation(on.id, { chrome: false })).not.toHaveProperty('chrome');
    expect(s.updateConversation(off.id, { chrome: true }).chrome).toBe(true);
    expect(s.updateConversation(off.id, { chrome: 'yes' as unknown as boolean })).not.toHaveProperty('chrome');
    s.updateConversation(off.id, { chrome: true });
    await s.flush();

    const file = path.join(userData, 'conversations.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { conversations: Record<string, unknown>[] };
    raw.conversations.find((c) => c.id === on.id)!.chrome = 'true';
    fs.writeFileSync(file, JSON.stringify(raw));
    const again = makeStore();
    await again.load();
    expect(again.getConversation(on.id)).not.toHaveProperty('chrome');
    expect(again.getConversation(off.id)?.chrome).toBe(true);
  });
});

describe('agent browser profile per session (§5.19)', () => {
  const HARBOR_TOOLS = '11111111-2222-4333-8444-555555555555';
  const CLIENT_PORTAL = 'bprof-client-portal';

  it('stores a valid profile id at creation and by patch; null, undefined and invalid ids clear it', async () => {
    const s = makeStore();
    await s.load();
    const project = await s.addProject(mkProjectDir('harbor'));
    const withProfile = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', browserProfileId: HARBOR_TOOLS });
    expect(withProfile.browserProfileId).toBe(HARBOR_TOOLS);
    const none = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', browserProfileId: undefined });
    expect('browserProfileId' in none).toBe(false);
    for (const bad of ['', 'short', 'a'.repeat(65), '../../Default', 'bprof harbor', 42, null]) {
      const c = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', browserProfileId: bad as unknown as string });
      expect('browserProfileId' in c).toBe(false);
    }

    expect(s.updateConversation(none.id, { browserProfileId: CLIENT_PORTAL }).browserProfileId).toBe(CLIENT_PORTAL);
    expect(s.updateConversation(none.id, { browserProfileId: HARBOR_TOOLS }).browserProfileId).toBe(HARBOR_TOOLS);
    expect(s.updateConversation(none.id, { browserProfileId: null as unknown as string })).not.toHaveProperty('browserProfileId');
    s.updateConversation(none.id, { browserProfileId: CLIENT_PORTAL });
    expect(s.updateConversation(none.id, { browserProfileId: undefined })).not.toHaveProperty('browserProfileId');
    s.updateConversation(none.id, { browserProfileId: CLIENT_PORTAL });
    expect(s.updateConversation(none.id, { browserProfileId: 'bprof/client' })).not.toHaveProperty('browserProfileId');
    s.updateConversation(none.id, { browserProfileId: CLIENT_PORTAL });
    expect(s.updateConversation(none.id, { browserProfileId: 7 as unknown as string })).not.toHaveProperty('browserProfileId');
    // a patch without the key leaves it alone
    expect(s.updateConversation(withProfile.id, { title: 'Calendar import' }).browserProfileId).toBe(HARBOR_TOOLS);
    // returned objects are copies
    s.getConversation(withProfile.id)!.browserProfileId = CLIENT_PORTAL;
    expect(s.getConversation(withProfile.id)!.browserProfileId).toBe(HARBOR_TOOLS);
  });

  it('keeps a valid id through a reload and drops an invalid one from a loaded record', async () => {
    const s = makeStore();
    await s.load();
    const project = await s.addProject(mkProjectDir('harbor'));
    const kept = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', browserProfileId: HARBOR_TOOLS });
    const badString = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', browserProfileId: CLIENT_PORTAL });
    const badNumber = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', browserProfileId: CLIENT_PORTAL });
    const badNull = s.createConversation({ projectId: project.id, permissionMode: 'default', origin: 'app', browserProfileId: CLIENT_PORTAL });
    await s.flush();

    const file = path.join(userData, 'conversations.json');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { conversations: Record<string, unknown>[] };
    const rec = (id: string) => raw.conversations.find((c) => c.id === id)!;
    rec(badString.id).browserProfileId = '../Default';
    rec(badNumber.id).browserProfileId = 12345678;
    rec(badNull.id).browserProfileId = null;
    fs.writeFileSync(file, JSON.stringify(raw));

    const again = makeStore();
    await again.load();
    expect(again.getConversation(kept.id)?.browserProfileId).toBe(HARBOR_TOOLS);
    for (const c of [badString, badNumber, badNull]) {
      expect(again.getConversation(c.id)).toBeDefined();
      expect(again.getConversation(c.id)).not.toHaveProperty('browserProfileId');
    }
  });
});
