// Session titles (ARCHITECTURE §9.4): auto title from the first prompt, replaced by the CLI's ai-title, never over a user rename;
// a rename while live reaches the CLI as rename_session.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConversationStore } from '../../../src/main/sessions/ConversationStore';
import { readJsonl } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});

afterEach(async () => {
  await H.cleanup();
});

describe('titles', () => {
  it('first prompt, then ai-title, and a user rename wins from then on (also after a restart)', async () => {
    H.extraEnv.FAKE_CLAUDE_AI_TITLE = 'Fix carer home header';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(conv.title).toBe('New session');
    expect(conv.titleSource).toBeUndefined();

    const prompt = `  Please fix the header overlap on the carer home screen, it breaks on small phones and tablets\nsecond line`;
    await H.sm.send(conv.id, prompt);
    const firstTitle = H.store.getConversation(conv.id)!.title;
    expect(firstTitle).toBe(Array.from('Please fix the header overlap on the carer home screen, it breaks on small phones and tablets').slice(0, 80).join('').trim());
    expect(Array.from(firstTitle).length).toBeLessThanOrEqual(80);

    await H.waitFor(() => H.store.getConversation(conv.id)!.title === 'Fix carer home header', 'the ai-title');
    expect(H.store.getConversation(conv.id)!.titleSource).toBeUndefined();
    await H.waitFor(() => H.state(conv.id)?.phase === 'idle', 'idle');

    // rename while live: persisted as a user title and sent to the CLI (the fake writes it as a custom-title record)
    const renamed = await H.sm.rename(conv.id, '  Carer header\nwork ');
    expect(renamed).toMatchObject({ title: 'Carer header work', titleSource: 'user' });
    const transcript = H.store.latestSegment(conv.id)!.transcriptPath;
    await H.waitFor(() => readJsonl(transcript).some((r) => r.type === 'custom-title' && r.customTitle === 'Carer header work'), 'rename_session');
    await H.waitFor(() => H.events.some((e) => e.type === 'summaries.changed'
      && e.summaries.some((s) => s.conversation.id === conv.id && s.conversation.title === 'Carer header work')), 'summaries.changed');
    await expect(H.sm.rename(conv.id, '   ')).rejects.toThrow(/name is required/);

    // a new process writes a fresh ai-title: the user title stays
    H.extraEnv.FAKE_CLAUDE_AI_TITLE = 'Another generated title';
    await H.sm.stop(conv.id);
    await H.sendAndWait(conv.id, 'Keep going');
    await H.waitFor(() => readJsonl(transcript).some((r) => r.type === 'ai-title' && r.aiTitle === 'Another generated title'), 'the second ai-title');
    await new Promise((r) => setTimeout(r, 50));
    expect(H.store.getConversation(conv.id)).toMatchObject({ title: 'Carer header work', titleSource: 'user' });

    await H.restart();
    await H.sm.open(conv.id);
    expect(H.store.getConversation(conv.id)).toMatchObject({ title: 'Carer header work', titleSource: 'user' });
    const reloaded = new ConversationStore({ dir: H.userData });
    await H.store.flush();
    await reloaded.load();
    expect(reloaded.getConversation(conv.id)!.titleSource).toBe('user');
  });

  it('open() picks up an ai-title written while the app was not watching; a named session is never auto-titled', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello there');
    expect(H.store.getConversation(conv.id)!.title).toBe('Hello there');
    await H.sm.stop(conv.id);
    const transcript = H.store.latestSegment(conv.id)!.transcriptPath;
    const { appendFileSync } = await import('node:fs');
    appendFileSync(transcript, `${JSON.stringify({ type: 'ai-title', aiTitle: 'Greeting exchange', sessionId: 'x' })}\n`);
    await H.sm.open(conv.id);
    expect(H.store.getConversation(conv.id)!.title).toBe('Greeting exchange');

    H.extraEnv.FAKE_CLAUDE_AI_TITLE = 'Generated';
    const named = await H.sm.create(H.project.id, { accountId: H.personal.id, title: 'Routine editor work' });
    expect(named.titleSource).toBe('user');
    await H.sendAndWait(named.id, 'Start with the editor');
    await H.waitFor(() => readJsonl(H.store.latestSegment(named.id)!.transcriptPath).some((r) => r.type === 'ai-title'), 'the ai-title record');
    await new Promise((r) => setTimeout(r, 50));
    expect(H.store.getConversation(named.id)!.title).toBe('Routine editor work');
  });
});
