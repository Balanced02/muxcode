// SessionManager.create and Conversation.routineId (ARCHITECTURE §5.8, §5.17): only a main-process caller (RoutineService) tags a session
// as a routine's run, through `internal`; whatever arrives inside `opts` (what conversations.create forwards) is never read for it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CreateConversationOptions } from '@shared/ipc';
import { makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});

afterEach(async () => {
  await H.cleanup();
});

describe('SessionManager.create: routine runs', () => {
  it('tags the session with internal.routineId; the tag survives the title rename, reaches summaries and a restart', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, title: 'Morning PR summary · Sep 17' }, { routineId: 'routine-pr-summary' });
    expect(conv).toMatchObject({ routineId: 'routine-pr-summary', title: 'Morning PR summary · Sep 17', titleSource: 'user' });
    expect(H.store.getConversation(conv.id)?.routineId).toBe('routine-pr-summary');
    const summary = (await H.sm.summaries()).find((s) => s.conversation.id === conv.id);
    expect(summary?.conversation.routineId).toBe('routine-pr-summary');

    await H.restart();
    expect(H.store.getConversation(conv.id)?.routineId).toBe('routine-pr-summary');
  });

  it('never reads a routineId from opts, and stores no blank one', async () => {
    const forged = { accountId: H.personal.id, routineId: 'routine-pr-summary' } as CreateConversationOptions;
    const fromOpts = await H.sm.create(H.project.id, forged);
    expect(fromOpts).not.toHaveProperty('routineId');
    const fromOptsWithInternal = await H.sm.create(H.project.id, forged, {});
    expect(fromOptsWithInternal).not.toHaveProperty('routineId');
    const blank = await H.sm.create(H.project.id, { accountId: H.personal.id }, { routineId: '' });
    expect(blank).not.toHaveProperty('routineId');
    const plain = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(plain).not.toHaveProperty('routineId');
    for (const c of [fromOpts, fromOptsWithInternal, blank, plain]) expect(H.store.getConversation(c.id)).not.toHaveProperty('routineId');
  });
});
