// The routes main lets a session window show (@shared/sessionWindows, ARCHITECTURE §2d) are the router's own (§6): the same tab list,
// and the hash it writes for each.
import { describe, expect, it } from 'vitest';
import { SESSION_TABS, sessionRoute, sessionRouteHash } from '@shared/sessionWindows';
import { formatRoute, parseHash, SESSION_TABS as ROUTER_TABS } from '../../../src/renderer/src/lib/router';

describe("a session window's routes", () => {
  it('share the tab list with the router', () => {
    expect(ROUTER_TABS).toBe(SESSION_TABS);
  });

  it("are the router's own hashes, and parse back to the same route", () => {
    for (const tab of SESSION_TABS) {
      const hash = formatRoute({ name: 'session', conversationId: 'conv-1', tab });
      expect(sessionRoute('conv-1', hash), tab).toBe(hash);
      expect(parseHash(sessionRouteHash('conv-1', hash)).route).toEqual({ name: 'session', conversationId: 'conv-1', tab });
    }
    const handoffHash = formatRoute({ name: 'handoff', conversationId: 'conv-1', toAccountId: 'acc tempo' });
    expect(sessionRoute('conv-1', handoffHash)).toBe(handoffHash);
    expect(parseHash(handoffHash).route).toEqual({ name: 'handoff', conversationId: 'conv-1', toAccountId: 'acc tempo' });
    expect(sessionRoute('conv-1', '#/s/conv-1/chat')).toBe(formatRoute({ name: 'session', conversationId: 'conv-1', tab: 'chat' }));
    // An id that needs encoding round-trips.
    const odd = 'conv/1 ?#';
    const oddHash = formatRoute({ name: 'session', conversationId: odd, tab: 'files' });
    expect(sessionRoute(odd, oddHash)).toBe(oddHash);
    expect(parseHash(sessionRouteHash(odd, 'junk')).route).toEqual({ name: 'session', conversationId: odd, tab: 'chat' });
  });
});
