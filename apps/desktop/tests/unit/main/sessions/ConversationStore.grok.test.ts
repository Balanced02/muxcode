// Grok in the conversation store (ARCHITECTURE §2e, §5.8): a Grok segment is `provider: 'grok'` + its updates.jsonl + the exact cwd its
// session opened with, and the store holds `(provider === 'grok') === isGrokTranscriptPath(transcriptPath)` for every segment it keeps.
// Only 'grok' is ever stored, so a Claude record loads and saves byte for byte as an older build wrote it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Conversation, Project, Segment } from '@shared/models';
import {
  ConversationStore, migrateConversationsFile, type ConversationPatch, type NewSegmentInput,
} from '../../../../src/main/sessions/ConversationStore';
import { makeTempDir } from '../../../fixtures/home.mjs';

const SID = '00000000-0000-7000-8000-000000000000';
const SID2 = '11111111-1111-7111-8111-111111111111';
const CWD = '/Users/alex/Projects/harbor';
const grokPath = (sid: string, home = '/Users/alex/.grok') => `${home}/sessions/${encodeURIComponent(CWD)}/${sid}/updates.jsonl`;
const claudePath = (sid: string) => `/Users/alex/.claude/projects/-Users-alex-Projects-harbor/${sid}.jsonl`;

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

const claudeSegment = (o: Partial<NewSegmentInput> = {}): NewSegmentInput => ({
  accountId: 'acc-claude', configDir: null, claudeSessionId: SID, transcriptPath: claudePath(SID), startedAt: 1_000, ...o,
});
const grokSegment = (o: Partial<NewSegmentInput> = {}): NewSegmentInput => ({
  provider: 'grok', accountId: 'acc-grok', configDir: null, claudeSessionId: SID, grokCwd: CWD, transcriptPath: grokPath(SID), startedAt: 1_000, ...o,
});

beforeEach(() => {
  root = makeTempDir('muxcode-convstore-grok-');
  userData = path.join(root, 'userData');
  clock = 1_000;
  seq = 0;
});

afterEach(async () => {
  for (const s of stores.splice(0)) await s.flush().catch(() => undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

/** A conversations.json record as the app writes it (key order included). */
const record = (o: Omit<Partial<Conversation>, 'segments'> & { segments: unknown[] }): Record<string, unknown> => ({
  id: 'c1', projectId: 'p1', title: 'Berth planner', cwd: CWD, createdAt: 1_000, updatedAt: 2_000, permissionMode: 'default', origin: 'app', ...o,
});

describe('migrateConversationsFile: provider fields', () => {
  it('a Claude-only file comes back byte for byte (nothing is added to a Claude record)', () => {
    const raw = { version: 1, conversations: [
      record({ id: 'c1', model: 'opus', effort: 'high', segments: [
        { id: 's1', index: 0, accountId: 'acc-1', configDir: null, claudeSessionId: SID, transcriptPath: claudePath(SID), startedAt: 1_000, endedAt: 1_500, endReason: 'limit_5h' },
        { id: 's2', index: 1, accountId: 'acc-2', configDir: '/Users/alex/.claude-work', claudeSessionId: SID2, transcriptPath: claudePath(SID2), startedAt: 1_600, handoffMode: 'summary' },
      ] }),
      record({ id: 'c2', segments: [] }),
    ] };
    const text = JSON.stringify(raw, null, 2);
    expect(JSON.stringify(migrateConversationsFile(JSON.parse(text)), null, 2)).toBe(text);
  });

  it('a Grok segment and Grok settings survive a load unchanged', () => {
    const grok = { id: 's1', index: 0, provider: 'grok', accountId: 'acc-grok', configDir: null, claudeSessionId: SID, transcriptPath: grokPath(SID), grokCwd: CWD, startedAt: 1_000 };
    const raw = { version: 1, conversations: [record({ segments: [grok], agentSettings: { grok: { model: 'grok-4.5', effort: 'low' } } })] };
    const text = JSON.stringify(raw);
    expect(JSON.stringify(migrateConversationsFile(JSON.parse(text)))).toBe(text);
    const nullEffort = { version: 1, conversations: [record({ segments: [], agentSettings: { grok: { effort: null } } })] };
    expect(migrateConversationsFile(structuredClone(nullEffort))).toEqual(nullEffort);
  });

  it("keeps `provider` only as 'grok' and `grokCwd` only as an absolute path on a Grok segment", () => {
    const seg = (o: Record<string, unknown>) => ({ id: `s-${seq++}`, index: seq, accountId: 'a', configDir: null, claudeSessionId: SID, startedAt: 1, ...o });
    const file = migrateConversationsFile({ version: 1, conversations: [record({ segments: [
      seg({ provider: 'claude', transcriptPath: claudePath(SID) }),
      seg({ provider: 'GROK', transcriptPath: claudePath(SID) }),
      seg({ provider: null, transcriptPath: claudePath(SID) }),
      seg({ transcriptPath: claudePath(SID), grokCwd: CWD }),
      seg({ provider: 'grok', transcriptPath: grokPath(SID), grokCwd: 'Projects/harbor' }),
      seg({ provider: 'grok', transcriptPath: grokPath(SID), grokCwd: 42 }),
      seg({ provider: 'grok', transcriptPath: grokPath(SID), grokCwd: `${CWD}\0x` }),
    ] })] });
    const segs = file.conversations[0]!.segments as unknown as Record<string, unknown>[];
    expect(segs.map((s) => 'provider' in s ? s.provider : '-')).toEqual(['-', '-', '-', '-', 'grok', 'grok', 'grok']);
    expect(segs.every((s) => !('grokCwd' in s))).toBe(true);
  });

  it('drops a segment whose provider and transcript path disagree, as it drops one without a session id', () => {
    const seg = (id: string, o: Record<string, unknown>) => ({ id, index: Number(id.slice(1)), accountId: 'a', configDir: null, claudeSessionId: SID, startedAt: 1, ...o });
    const file = migrateConversationsFile({ version: 1, conversations: [record({ segments: [
      seg('s0', { transcriptPath: claudePath(SID) }),
      seg('s1', { provider: 'grok', transcriptPath: claudePath(SID), grokCwd: CWD }),   // says Grok, reads as Claude
      seg('s2', { transcriptPath: grokPath(SID) }),                                    // says Claude, reads as Grok
      seg('s3', { provider: 'grok', transcriptPath: grokPath(SID), grokCwd: CWD }),
      seg('s4', { provider: 'grok' }),                                                 // no path at all
      seg('s5', {}),                                                                   // an old Claude record without a path stays
    ] })] });
    expect(file.conversations[0]!.segments.map((s) => s.id)).toEqual(['s0', 's3', 's5']);
  });

  it('agentSettings: only a valid grok model/effort is kept; nothing left removes the key; a newer key is kept as found', () => {
    const load = (agentSettings: unknown) => migrateConversationsFile({ version: 1, conversations: [record({ segments: [], agentSettings } as never)] })
      .conversations[0]!;
    for (const junk of ['grok-4.5', 42, null, [], {}, { grok: {} }, { grok: 'x' }, { grok: { model: '', effort: 'ultra' } }, { grok: { effort: 'ultracode' } }]) {
      expect('agentSettings' in load(junk), JSON.stringify(junk)).toBe(false);
    }
    expect(load({ grok: { model: 'grok-4.5', effort: 'max', extra: 1 } }).agentSettings).toEqual({ grok: { model: 'grok-4.5', effort: 'max' } });
    expect(load({ grok: { model: 7, effort: 'medium' } }).agentSettings).toEqual({ grok: { effort: 'medium' } });
    expect(load({ gemini: { model: 'x' }, grok: { model: 'grok-4.5' } }).agentSettings).toEqual({ gemini: { model: 'x' }, grok: { model: 'grok-4.5' } });
    expect(load({ gemini: 'not an object' }).agentSettings).toBeUndefined();
  });
});

describe('ConversationStore: the provider/path invariant', () => {
  it('appends a Claude segment exactly as before and a Grok segment with its provider fields; both survive a reload', async () => {
    const { store, harbor } = await harborStore();
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const claude = store.appendSegment(c.id, claudeSegment());
    expect(claude).toEqual({ ...claudeSegment(), id: 'id-3', index: 0 });
    expect(Object.keys(claude)).not.toContain('provider');
    const grok = store.appendSegment(c.id, grokSegment({ claudeSessionId: SID2, transcriptPath: grokPath(SID2) }));
    expect(grok).toEqual({ ...grokSegment({ claudeSessionId: SID2, transcriptPath: grokPath(SID2) }), id: 'id-4', index: 1 });
    await store.flush();
    const again = makeStore();
    await again.load();
    expect(again.getConversation(c.id)!.segments).toEqual([claude, grok]);
  });

  it('refuses a segment that breaks it, storing nothing and emitting nothing', async () => {
    const { store, harbor } = await harborStore();
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const events: Conversation[] = [];
    store.on('conversation', (x: Conversation) => events.push(x));
    clock = 5_000;
    const cases: [NewSegmentInput, RegExp][] = [
      [grokSegment({ transcriptPath: claudePath(SID) }), /Grok segment's transcript must be its session's updates\.jsonl/],
      [claudeSegment({ transcriptPath: grokPath(SID) }), /Claude segment's transcript can't be a Grok session's updates\.jsonl/],
      [grokSegment({ grokCwd: undefined }), /needs the absolute cwd/],
      [grokSegment({ grokCwd: 'Projects/harbor' }), /grokCwd must be an absolute path/],
      [claudeSegment({ grokCwd: CWD }), /Only a Grok segment has a grokCwd/],
      [claudeSegment({ provider: 'claude' as never }), /Unknown segment provider "claude"/],
    ];
    for (const [input, message] of cases) expect(() => store.appendSegment(c.id, input), message.source).toThrow(message);
    expect(store.getConversation(c.id)!.segments).toEqual([]);
    expect(store.getConversation(c.id)!.updatedAt).toBe(1_000);
    expect(events).toEqual([]);
  });

  it('updateSegment keeps it too: a patch that would break it changes nothing', async () => {
    const { store, harbor } = await harborStore();
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const grok = store.appendSegment(c.id, grokSegment());
    const claude = store.appendSegment(c.id, claudeSegment({ claudeSessionId: SID2, transcriptPath: claudePath(SID2) }));
    // The session moved to a long-name slug dir (TF 10.4): still a Grok path, so it is accepted.
    const moved = `/Users/alex/.grok/sessions/harbor-3f2a9c/${SID}/updates.jsonl`;
    expect(store.updateSegment(c.id, grok.id, { transcriptPath: moved }).transcriptPath).toBe(moved);
    expect(() => store.updateSegment(c.id, grok.id, { transcriptPath: claudePath(SID) })).toThrow(/updates\.jsonl/);
    expect(() => store.updateSegment(c.id, grok.id, { provider: undefined })).toThrow(/Claude segment's transcript/);
    expect(() => store.updateSegment(c.id, grok.id, { grokCwd: 'harbor' })).toThrow(/absolute/);
    expect(() => store.updateSegment(c.id, claude.id, { provider: 'grok' })).toThrow(/Grok segment's transcript/);
    expect(() => store.updateSegment(c.id, claude.id, { grokCwd: CWD })).toThrow(/Only a Grok segment/);
    const segs = store.getConversation(c.id)!.segments;
    expect(segs[0]).toEqual({ ...grok, transcriptPath: moved });
    expect(segs[1]).toEqual(claude);
    // A Claude segment's ordinary patches are untouched by any of this.
    expect(store.updateSegment(c.id, claude.id, { firstTurnCacheCreationTokens: 1200 }).firstTurnCacheCreationTokens).toBe(1200);
  });
});

describe('Conversation.agentSettings', () => {
  it('is stored at creation only when something valid is set, and never touches the Claude model', async () => {
    const { store, harbor } = await harborStore();
    const a = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', model: 'opus',
      agentSettings: { grok: { model: 'grok-4.5', effort: 'low' } } });
    expect(a.model).toBe('opus');
    expect(a.agentSettings).toEqual({ grok: { model: 'grok-4.5', effort: 'low' } });
    const b = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app', agentSettings: { grok: {} } });
    expect('agentSettings' in b).toBe(false);
    const junk = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app',
      agentSettings: { gemini: { model: 'x' } } as never });
    expect('agentSettings' in junk).toBe(false);
  });

  it('a patch replaces it with its valid part; null, undefined or nothing valid clear it; a non-object is ignored', async () => {
    const { store, harbor } = await harborStore();
    const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
    const patch = (agentSettings: unknown) => store.updateConversation(c.id, { agentSettings } as ConversationPatch);
    expect(patch({ grok: { model: 'grok-4.5' } }).agentSettings).toEqual({ grok: { model: 'grok-4.5' } });
    expect(patch({ grok: { model: 'grok-4.5', effort: null }, gemini: { model: 'x' } }).agentSettings).toEqual({ grok: { model: 'grok-4.5', effort: null } });
    expect(patch('grok-4.7').agentSettings).toEqual({ grok: { model: 'grok-4.5', effort: null } });
    expect('agentSettings' in patch({ grok: { model: '' } })).toBe(false);
    patch({ grok: { effort: 'high' } });
    expect('agentSettings' in patch(null)).toBe(false);
    patch({ grok: { effort: 'high' } });
    expect('agentSettings' in patch(undefined)).toBe(false);
  });
});

it('a Grok segment is found by its session id like any other (findBySessionId)', async () => {
  const { store, harbor } = await harborStore();
  const c = store.createConversation({ projectId: harbor.id, permissionMode: 'default', origin: 'app' });
  const s: Segment = store.appendSegment(c.id, grokSegment());
  expect(store.findBySessionId(SID)?.segment).toEqual(s);
});
