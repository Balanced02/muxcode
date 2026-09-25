// What the Inbox remembers on this phone and only on this phone (src/inbox/memory.ts; docs/REMOTE.md §7, §9): the requests it
// answered until the Mac stops listing them, the errors it dismissed, the cards it acted on while the Mac catches up, and today's
// "cleared" record — which lists only this phone's own decisions and starts over at midnight.

import { describe, expect, it } from 'vitest';

import { CLEARED_CAP } from '@shared/inbox/cleared';

import { SETTLE_MS, createDeckMemory } from '@mobile/inbox/memory';

import { CARER, CARER_REQUEST, COPY, MIN, NOW } from './story';

function memory(start = NOW) {
  let clock = start;
  const m = createDeckMemory({ now: () => clock });
  let changes = 0;
  m.subscribe(() => {
    changes += 1;
  });
  return { m, tick: (ms: number) => (clock += ms), changes: () => changes };
}

describe('the deck memory', () => {
  it('holds an answered request until the Mac stops listing it, and says so only when something changed', () => {
    const { m, changes } = memory();
    m.answered('conv-carer', CARER_REQUEST.requestId);
    m.answered('conv-carer', CARER_REQUEST.requestId);
    expect(m.get().answered).toEqual({ 'conv-carer': [CARER_REQUEST.requestId] });
    expect(changes()).toBe(1);
    m.prune([CARER]);                                     // still pending at the Mac: kept
    expect(m.get().answered['conv-carer']).toEqual([CARER_REQUEST.requestId]);
    m.prune([{ ...CARER, live: { ...CARER.live!, pendingPermissions: [] } }, COPY]);
    expect(m.get().answered).toEqual({});
    expect(changes()).toBe(2);
  });

  it('keeps at most 32 answered ids for one session, the newest', () => {
    const { m } = memory();
    for (let i = 0; i < 40; i++) m.answered('conv-carer', `r${i}`);
    expect(m.get().answered['conv-carer']).toHaveLength(32);
    expect(m.get().answered['conv-carer']![0]).toBe('r8');
  });

  it('dismisses an error by its exact failure, once', () => {
    const { m, changes } = memory();
    m.dismiss('conv-household:1:Claude Code exited (code 1)');
    m.dismiss('conv-household:1:Claude Code exited (code 1)');
    expect([...m.get().dismissedErrors]).toEqual(['conv-household:1:Claude Code exited (code 1)']);
    expect(changes()).toBe(1);
  });

  it('settles a card for SETTLE_MS and no longer: a card whose action did not take comes back', () => {
    const { m, tick } = memory();
    m.settle('conv-invoice:limit:');
    expect([...m.settling(NOW)]).toEqual(['conv-invoice:limit:']);
    tick(SETTLE_MS - 1);
    expect(m.settling(NOW + SETTLE_MS - 1).has('conv-invoice:limit:')).toBe(true);
    expect(m.settling(NOW + SETTLE_MS).size).toBe(0);
    // A later settle drops what already expired rather than growing for ever.
    tick(1);
    m.settle('conv-repeat:review:');
    expect([...m.get().settling.keys()]).toEqual(['conv-repeat:review:']);
  });

  it('records what this phone cleared, newest first, today only, and capped like the desktop\'s log', () => {
    const { m, tick } = memory();
    const first = m.record({ conversationId: 'conv-carer', title: 'Carer home layout pass', verb: 'Allowed', tool: 'Bash', target: 'npm test' });
    tick(MIN);
    m.record({ conversationId: 'conv-copy', title: 'Onboarding copy pass', verb: 'Answered' });
    expect(first).toMatchObject({ at: NOW, verb: 'Allowed', tool: 'Bash', target: 'npm test' });
    expect(m.today(NOW + MIN).map((e) => e.verb)).toEqual(['Answered', 'Allowed']);
    // The day turns: yesterday's entries fall away on read, without a write.
    const tomorrow = new Date(NOW);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 5, 0, 0);
    expect(m.today(tomorrow.getTime())).toEqual([]);
    for (let i = 0; i < CLEARED_CAP + 5; i++) m.record({ conversationId: `c${i}`, title: 't', verb: 'Allowed' });
    expect(m.get().cleared.length).toBeLessThanOrEqual(CLEARED_CAP);
  });

  it('remembers the card on screen, so a tab switch and the badge read one deck', () => {
    const { m, changes } = memory();
    m.show('conv-copy');
    m.show('conv-copy');
    expect(m.get().currentId).toBe('conv-copy');
    m.show(undefined);
    expect('currentId' in m.get()).toBe(false);
    expect(changes()).toBe(2);
  });
});
