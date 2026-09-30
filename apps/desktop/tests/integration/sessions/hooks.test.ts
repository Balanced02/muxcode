// Hook blocks and messages end to end: SessionManager against the fake CLI's hooks (fake-claude.mjs .fake-hooks.json, shaped as CLI
// 2.1.284 reports them, TF 5.3), live and after a restart reads the transcript back (ARCHITECTURE §3, §5.8).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { setHooks } from '../../fixtures/home.mjs';
import { makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});

afterEach(async () => {
  await H.cleanup();
});

const shown = (items: ChatItem[]) => items.flatMap((i) => (
  i.kind === 'user' ? [['user', i.text]] : i.kind === 'assistant_text' ? [['claude', i.text]] : i.kind === 'system_note' ? [[i.level, i.text]] : []
));

describe('hooks', () => {
  it('a prompt a UserPromptSubmit hook blocks shows the reason as a warning, once, live and after a restart', async () => {
    setHooks(H.defaultProfile.dir, { userPromptSubmit: { block: 'Deploys need a ticket number' } });
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const state = await H.sendAndWait(conv.id, 'Deploy the berth planner');
    expect(state.phase).toBe('idle');
    expect(shown(H.items(conv.id))).toEqual([
      ['user', 'Deploy the berth planner'],
      ['warn', 'UserPromptSubmit operation blocked by hook:\nDeploys need a ticket number'],
    ]);

    await H.sm.stop(conv.id);
    await H.restart();
    const opened = await H.sm.open(conv.id);
    // The CLI kept no record of the prompt: the warning is all that is left of it, so it names it.
    expect(shown(opened.items)).toEqual([
      ['warn', 'UserPromptSubmit operation blocked by hook:\nDeploys need a ticket number\n\nOriginal prompt: Deploy the berth planner'],
    ]);
  });

  it("a hook's message to the user and a Stop hook's feedback to Claude are shown, live and after a restart", async () => {
    setHooks(H.defaultProfile.dir, {
      userPromptSubmit: { systemMessage: 'Remember: staging only today' }, stop: { block: 'Run the tests before finishing' },
    });
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Fix the header overlap');
    const expected = [
      ['user', 'Fix the header overlap'],
      ['info', 'UserPromptSubmit says: Remember: staging only today'],
      ['claude', 'Echo: Fix the header overlap'],
      ['warn', 'Stop hook feedback:\nRun the tests before finishing'],
      ['claude', 'Addressed the Stop hook: Run the tests before finishing'],
    ];
    expect(shown(H.items(conv.id))).toEqual(expected);

    await H.sm.stop(conv.id);
    await H.restart();
    expect(shown((await H.sm.open(conv.id)).items)).toEqual(expected);
  });

  it("a Stop hook's continue: false is a note live (the wire has no reason) and names its stopReason after a restart", async () => {
    setHooks(H.defaultProfile.dir, { stop: { continue: false, stopReason: 'Session budget reached' } });
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Tidy the imports');
    expect(shown(H.items(conv.id)).slice(-1)).toEqual([['info', 'A Stop hook stopped Claude from continuing.']]);

    await H.sm.stop(conv.id);
    await H.restart();
    expect(shown((await H.sm.open(conv.id)).items).slice(-1)).toEqual([['info', 'Stop hook stopped Claude: Session budget reached']]);
  });
});
