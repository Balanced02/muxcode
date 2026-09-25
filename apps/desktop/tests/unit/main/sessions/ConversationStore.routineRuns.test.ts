// Conversation.routineId (ARCHITECTURE §5.8, §5.17): a routine run's session carries its routine, set at creation or by the startup
// backfill (tagRoutineRuns), never by a patch. The backfill tags only untagged sessions, never moves one in the list, persists and emits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Conversation, Project } from '@shared/models';
import { ConversationStore, migrateConversationsFile, type ConversationPatch } from '../../../../src/main/sessions/ConversationStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

let root: string;
let userData: string;
let clock: number;
let seq: number;
const stores: ConversationStore[] = [];

function makeStore(): ConversationStore {
  const s = new ConversationStore({ dir: userData, debounceMs: 5, now: () => clock, newId: () => `id-${++seq}` });
  stores.push(s);
  return s;
}

async function harborStore(): Promise<{ store: ConversationStore; harbor: Project }> {
  const dir = path.join(root, 'Projects', 'harbor');
  fs.mkdirSync(dir, { recursive: true });
  const store = makeStore();
  await store.load();
  return { store, harbor: await store.addProject(dir) };
}

beforeEach(() => {
  root = makeTempDir('muxcode-convstore-routines-');
  userData = path.join(root, 'userData');
  clock = 1_000;
  seq = 0;
});

afterEach(async () => {
  for (const s of stores.splice(0)) await s.flush().catch(() => undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Conversation.routineId at creation', () => {
  it('is stored only when a non-empty string, and survives a reload', async () => {
    const { store, harbor } = await harborStore();
    const run = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', routineId: 'routine-pr-summary' });
    expect(run.routineId).toBe('routine-pr-summary');
    const plain = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    expect('routineId' in plain).toBe(false);
    for (const bad of ['', undefined, null, 42, { id: 'routine-pr-summary' }]) {
      const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', routineId: bad as unknown as string });
      expect('routineId' in c).toBe(false);
    }
    await store.flush();
    const again = makeStore();
    await again.load();
    expect(again.getConversation(run.id)?.routineId).toBe('routine-pr-summary');
    expect(again.getConversation(plain.id)).not.toHaveProperty('routineId');
  });

  it('is not user-editable: a patch cannot set, change or clear it; rename, archive and unarchive keep it', async () => {
    const { store, harbor } = await harborStore();
    const run = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', routineId: 'routine-pr-summary' });
    const plain = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const forged = (routineId: unknown) => ({ title: 'Berth planner', routineId }) as unknown as ConversationPatch;
    expect(store.updateConversation(plain.id, forged('routine-pr-summary'))).not.toHaveProperty('routineId');
    expect(store.updateConversation(run.id, forged('routine-other')).routineId).toBe('routine-pr-summary');
    expect(store.updateConversation(run.id, forged(undefined)).routineId).toBe('routine-pr-summary');
    expect(store.renameConversation(run.id, 'Morning PR summary · Sep 17').routineId).toBe('routine-pr-summary');
    expect(store.archiveConversation(run.id).routineId).toBe('routine-pr-summary');
    expect(store.unarchiveConversation(run.id).routineId).toBe('routine-pr-summary');
  });
});

describe('migrateConversationsFile: routineId', () => {
  it('keeps a non-empty string and drops anything else', async () => {
    const base = { projectId: 'p1', cwd: '/Users/alex/Projects/harbor', title: 'Morning PR summary · Sep 17', segments: [] };
    const file = migrateConversationsFile({ version: 1, conversations: [
      { ...base, id: 'c-kept', routineId: 'routine-pr-summary' },
      { ...base, id: 'c-blank', routineId: '' },
      { ...base, id: 'c-number', routineId: 7 },
      { ...base, id: 'c-null', routineId: null },
      { ...base, id: 'c-none' },
    ] });
    const byId = new Map(file.conversations.map((c) => [c.id, c]));
    expect(byId.get('c-kept')?.routineId).toBe('routine-pr-summary');
    for (const id of ['c-blank', 'c-number', 'c-null', 'c-none']) expect(byId.get(id)).not.toHaveProperty('routineId');

    // and through a real load
    const { store, harbor } = await harborStore();
    const good = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', routineId: 'routine-pr-summary' });
    const bad = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', routineId: 'routine-pr-summary' });
    await store.flush();
    const onDisk = path.join(userData, 'conversations.json');
    const raw = JSON.parse(fs.readFileSync(onDisk, 'utf8')) as { conversations: Record<string, unknown>[] };
    raw.conversations.find((c) => c.id === bad.id)!.routineId = { id: 'routine-pr-summary' };
    fs.writeFileSync(onDisk, JSON.stringify(raw));
    const again = makeStore();
    await again.load();
    expect(again.getConversation(good.id)?.routineId).toBe('routine-pr-summary');
    expect(again.getConversation(bad.id)).toBeDefined();
    expect(again.getConversation(bad.id)).not.toHaveProperty('routineId');
  });
});

describe('ConversationStore.tagRoutineRuns (the startup backfill)', () => {
  it('tags only untagged sessions, never overwrites or moves one, skips unknown ids, persists and emits once per change', async () => {
    const { store, harbor } = await harborStore();
    clock = 2_000;
    const older = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', title: 'Morning PR summary · Sep 16' });
    clock = 3_000;
    const tagged = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', routineId: 'routine-triage' });
    clock = 4_000;
    const newer = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', title: 'Morning PR summary · Sep 17' });
    const order = store.listAllConversations().map((c) => c.id);
    expect(order).toEqual([newer.id, tagged.id, older.id]);

    const seen: Conversation[] = [];
    store.on('conversation', (c: Conversation) => seen.push(c));
    clock = 9_000;
    const changed = store.tagRoutineRuns([
      { conversationId: older.id, routineId: 'routine-pr-summary' },
      { conversationId: newer.id, routineId: 'routine-pr-summary' },
      { conversationId: tagged.id, routineId: 'routine-pr-summary' },    // already another routine's: left alone
      { conversationId: 'conv-gone', routineId: 'routine-pr-summary' },  // unknown: skipped
      { conversationId: older.id, routineId: 'routine-other' },          // tagged a moment ago: not overwritten
      { conversationId: older.id, routineId: '' },                       // blank: skipped
    ]);
    expect(changed).toBe(2);
    expect(store.getConversation(older.id)).toMatchObject({ routineId: 'routine-pr-summary', updatedAt: 2_000 });
    expect(store.getConversation(newer.id)).toMatchObject({ routineId: 'routine-pr-summary', updatedAt: 4_000 });
    expect(store.getConversation(tagged.id)).toMatchObject({ routineId: 'routine-triage', updatedAt: 3_000 });
    expect(store.getConversation('conv-gone')).toBeUndefined();
    expect(store.listAllConversations().map((c) => c.id)).toEqual(order);   // updatedAt untouched, so the order is too

    expect(seen.map((c) => [c.id, c.routineId])).toEqual([[older.id, 'routine-pr-summary'], [newer.id, 'routine-pr-summary']]);
    seen[0]!.routineId = 'mutated';                                          // events carry copies
    expect(store.getConversation(older.id)?.routineId).toBe('routine-pr-summary');

    // idempotent: a second pass changes nothing and says nothing
    expect(store.tagRoutineRuns([{ conversationId: older.id, routineId: 'routine-pr-summary' }])).toBe(0);
    expect(store.tagRoutineRuns([])).toBe(0);
    expect(seen).toHaveLength(2);

    // persisted: the debounced save lands without an explicit flush. Polled with fresh stores (load() never writes) rather than a
    // fixed 60 ms, which a loaded machine (the full suite) can spend before the atomic write and rename finish.
    let again!: ConversationStore;
    await vi.waitFor(async () => {
      again = makeStore();
      await again.load();
      expect(again.getConversation(older.id)?.routineId).toBe('routine-pr-summary');
    }, { timeout: 5_000, interval: 20 });
    expect(again.getConversation(older.id)).toMatchObject({ routineId: 'routine-pr-summary', updatedAt: 2_000 });
    expect(again.getConversation(newer.id)?.routineId).toBe('routine-pr-summary');
    expect(again.getConversation(tagged.id)?.routineId).toBe('routine-triage');
  });

  it('tags an archived session like any other record, and keeps it archived', async () => {
    const { store, harbor } = await harborStore();
    const archived = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    store.archiveConversation(archived.id);
    expect(store.tagRoutineRuns([{ conversationId: archived.id, routineId: 'routine-pr-summary' }])).toBe(1);
    expect(store.getConversation(archived.id)).toMatchObject({ archived: true, routineId: 'routine-pr-summary' });
  });
});
