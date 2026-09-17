// Adversarial checks without the frame engine: summaries() cost, history dedupe scope, stderr redaction, malformed handoff input
// (ARCHITECTURE §5.8 summaries / Loading history, §5.16; §0 rule 1).
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffPackage, Segment } from '@shared/models';

vi.mock('../../../../src/main/sessions/jsonl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/main/sessions/jsonl')>();
  return { ...actual, readJsonlRecords: vi.fn(actual.readJsonlRecords), readHeadTail: vi.fn(actual.readHeadTail) };
});

const jsonl = await import('../../../../src/main/sessions/jsonl');
const { loadConversationItems } = await import('../../../../src/main/sessions/history');
const { stderrForUi } = await import('../../../../src/main/sessions/SessionManager');
const { renderHandoffSummary, HANDOFF_PREAMBLE } = await import('../../../../src/main/sessions/handoff');
const { setScenario } = await import('../../../fixtures/home.mjs');
const { makeHarness } = await import('../../../integration/sessions/harness');
type Harness = Awaited<ReturnType<typeof makeHarness>>;

describe('summaries() cost', () => {
  let H: Harness;
  beforeEach(async () => {
    H = await makeHarness();
  });
  afterEach(async () => {
    await H.cleanup();
  });

  it('reads only transcript tails for sessions that are not open, and caches them by size + mtime', async () => {
    const a = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(a.id, 'Remember the codeword PAPAYA-42');
    setScenario(H.workProfile.dir, 'limit_on_first_turn');
    const b = await H.sm.create(H.project.id, { accountId: H.work.id });
    await H.sendAndWait(b.id, 'Hit the limit');
    await H.restart();

    const full = vi.mocked(jsonl.readJsonlRecords);
    const tail = vi.mocked(jsonl.readHeadTail);
    full.mockClear();
    tail.mockClear();
    const summaries = await H.sm.summaries();
    expect(full).not.toHaveBeenCalled();
    expect(tail).toHaveBeenCalledTimes(2);
    expect(tail.mock.calls.every((c) => c[1] === 0)).toBe(true);           // no head lines either
    const byId = new Map(summaries.map((s) => [s.conversation.id, s]));
    expect(byId.get(a.id)!.status).toBe('idle');
    // limited before the restart and the account is still blocked: awaiting, not idle
    expect(byId.get(b.id)).toMatchObject({ status: 'awaiting', activity: { kind: 'limited' } });

    tail.mockClear();
    await H.sm.summaries();
    expect(tail).not.toHaveBeenCalled();                                   // unchanged transcripts: cached

    const opened = await H.sm.open(b.id);                                  // opening reads the whole history
    expect(full).toHaveBeenCalled();
    expect(opened.live).toMatchObject({ phase: 'limited', limit: { accountId: H.work.id, kind: 'five_hour' } });
    await expect(H.sm.send(b.id, 'Try again')).rejects.toThrow(/claude-work isn't available/);
    expect(H.log()).toHaveLength(2);                                       // no process spawned for a known limit
  });
});

describe('history dedupe scope', () => {
  const seg = (index: number, over: Partial<Segment>): Segment => ({
    id: `seg-${index}`, index, accountId: index % 2 ? 'acc-personal' : 'acc-work', configDir: null, claudeSessionId: `sid-${index}`,
    transcriptPath: `/Users/alex/.claude/projects/-Users-alex-Projects-harbor/sid-${index}.jsonl`, startedAt: 1_789_000_000_000 + index, ...over,
  });
  const user = (uuid: string, text: string) => ({ type: 'user', uuid, parentUuid: null, isSidechain: false, sessionId: 's', timestamp: '2026-09-16T10:00:00.000Z', message: { role: 'user', content: text } });
  const meta = (uuid: string) => ({ type: 'attachment', uuid, parentUuid: null, isSidechain: false, attachment: { type: 'session_context' } });

  it('drops copied records only in fork segments; summary and clean segments keep every record', async () => {
    const shared = randomUUID();
    const records: Record<string, object[]> = {
      'sid-0': [user(randomUUID(), 'First'), meta(shared)],              // the shared uuid renders nothing here
      'sid-1': [user(shared, 'Summary segment prompt')],
      'sid-2': [user(shared, 'Clean segment prompt')],
      'sid-3': [user(shared, 'Fork copy of an earlier record')],
    };
    const read = async (p: string) => records[p.slice(p.lastIndexOf('/') + 1, -'.jsonl'.length)] ?? [];
    const texts = async (segments: Segment[]) => (await loadConversationItems(segments, read, async () => []))
      .flatMap((i) => (i.kind === 'user' ? [i.text] : []));
    expect(await texts([seg(0, {}), seg(1, { handoffMode: 'summary' })])).toEqual(['First', 'Summary segment prompt']);
    expect(await texts([seg(0, {}), seg(2, { handoffMode: 'clean', claudeSessionId: 'sid-2', transcriptPath: '/x/sid-2.jsonl' })]))
      .toEqual(['First', 'Clean segment prompt']);
    expect(await texts([seg(0, {}), seg(3, { handoffMode: 'full_history', claudeSessionId: 'sid-3', transcriptPath: '/x/sid-3.jsonl' })]))
      .toEqual(['First']);
    expect(await texts([seg(0, {}), seg(3, { claudeSessionId: 'sid-3', transcriptPath: '/x/sid-3.jsonl' })])).toEqual(['First']);   // v1 data
  });
});

describe('stderrForUi', () => {
  it('drops stdout echoes and redacts tokens, bearer values, secret key=value pairs and secret env values', () => {
    const env = { HOME: '/Users/alex', GITHUB_TOKEN: 'ghp_fakeSecretValue0123456789', AWS_SECRET_ACCESS_KEY: 'fake/secret+value==', LANG: 'en_US.UTF-8' };
    const tail = [
      '[stdout, not JSON] {"partial": true',
      'using key sk-ant-api03-FakeKeyValue_0123456789',
      'Authorization: Bearer fake.jwt.value',
      'api_key="quoted fake value" password=hunter2fake',
      'upload failed for fake/secret+value== and ghp_fakeSecretValue0123456789',
      'OAuth token has expired or been revoked · Please run /login',
      'Error: something broke in /Users/alex/Projects/harbor',
    ].join('\n');
    const out = stderrForUi(tail, 10, env);
    expect(out).not.toContain('[stdout, not JSON]');
    for (const secret of ['FakeKeyValue_0123456789', 'fake.jwt.value', 'quoted fake value', 'hunter2fake', 'fake/secret+value==', 'ghp_fakeSecretValue0123456789']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('Error: something broke in /Users/alex/Projects/harbor');
    expect(out).toContain('OAuth token has expired');
  });
});

describe('renderHandoffSummary with renderer input', () => {
  it('ignores malformed items and a non-string message', () => {
    const pkg = { sections: { project: 'Harbor app', objective: 'Ship it', decisions: '- keep tabs', next: 'Write tests' }, items: [null, 7, { key: 'decisions', included: false }] };
    expect(renderHandoffSummary(pkg as unknown as HandoffPackage, 42 as unknown as string))
      .toBe(`${HANDOFF_PREAMBLE}\n\nPROJECT\nHarbor app\n\nOBJECTIVE\nShip it\n\nNEXT\nWrite tests`);
    const noItems = { sections: pkg.sections } as unknown as HandoffPackage;
    expect(renderHandoffSummary(noItems)).toContain('DECISIONS\n- keep tabs');
  });
});
