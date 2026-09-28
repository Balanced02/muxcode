// The computer-control routes (`#/settings/computer-control`, `#/computer/setup`) and the mock backend's computer group: every
// `?computer=` variant builds, and a computer card is answered the way main answers it — exactly one of the request's own grant
// suggestions, never a plain allow, never through the CLI — so dev:web can't show a flow the real app refuses.
import { describe, expect, it, vi } from 'vitest';
import { formatRoute, parseHash } from '../../../../src/renderer/src/lib/router';
import { createMockMux } from '../../../../src/renderer/src/mock/mockMux';
import { COMPUTER_MOCK_VARIANTS, MOCK_COMPUTER_CONVERSATION_ID } from '../../../../src/renderer/src/mock/computerMock';

describe('routes', () => {
  it('Settings can open at the Computer control section', () => {
    expect(parseHash('#/settings/computer-control').route).toEqual({ name: 'settings', section: 'computer-control' });
    expect(formatRoute({ name: 'settings', section: 'computer-control' })).toBe('#/settings/computer-control');
    expect(parseHash('#/settings').route).toEqual({ name: 'settings' });
    expect(parseHash('#/settings/nope').route.name).toBe('notFound');
  });

  it('the setup has its own route', () => {
    expect(parseHash('#/computer/setup').route).toEqual({ name: 'computerSetup' });
    expect(formatRoute({ name: 'computerSetup' })).toBe('#/computer/setup');
    expect(parseHash('#/computer').route.name).toBe('notFound');
  });
});

describe('the mock computer group', () => {
  it('every variant builds, and the design session is where computer control happens', async () => {
    for (const computer of COMPUTER_MOCK_VARIANTS) {
      const mux = createMockMux({ computer });
      const state = await mux.computer.getState();
      expect(state.included).toBe(computer !== 'missing');
      const settings = (await mux.app.getInfo()).settings;
      expect(settings.computerSetupDone).toBe(!['off', 'setup', 'halfway', 'missing'].includes(computer));
    }
    const summaries = await createMockMux({ computer: 'viewing' }).projects.summaries();
    const s = summaries.find((x) => x.conversation.id === MOCK_COMPUTER_CONVERSATION_ID)!;
    expect(s.conversation.computer).toBe(true);
    expect(s.live?.computer?.phase).toBe('viewing');
  });

  it('a card: a plain allow is refused, one of its own suggestions grants the level and Claude starts viewing', async () => {
    const mux = createMockMux({ computer: 'card' });
    const live = (await mux.projects.summaries()).find((x) => x.conversation.id === MOCK_COMPUTER_CONVERSATION_ID)!.live!;
    const req = live.pendingPermissions[0]!;
    // Like main (MAX_LEVEL click): a card offers see and click; typing is not in this version.
    expect(req.computer?.options).toEqual(['see', 'click']);
    await expect(mux.conversations.respondPermission(MOCK_COMPUTER_CONVERSATION_ID, req.requestId, { behavior: 'allow' }))
      .rejects.toThrow('Pick what Claude may do in Preview.');
    await expect(mux.conversations.respondPermission(MOCK_COMPUTER_CONVERSATION_ID, req.requestId, {
      behavior: 'allow', updatedPermissions: [{ type: 'muxcodeComputerGrant', bundleId: 'com.apple.Preview', teamId: null, level: 'type', destination: 'session' }],
    })).rejects.toThrow('Pick what Claude may do in Preview.');
    await mux.conversations.respondPermission(MOCK_COMPUTER_CONVERSATION_ID, req.requestId, { behavior: 'allow', updatedPermissions: [req.suggestions![0]] });
    const after = (await mux.projects.summaries()).find((x) => x.conversation.id === MOCK_COMPUTER_CONVERSATION_ID)!.live!;
    expect(after.pendingPermissions).toEqual([]);
    expect(after.computer?.phase).toBe('viewing');
    expect(after.computer?.grants.map((g) => [g.app.name, g.level])).toEqual([['Preview', 'see']]);
    const log = await mux.computer.auditLog();
    expect(log[0]).toMatchObject({ outcome: 'granted', app: { name: 'Preview' }, level: 'see' });
  });

  it('Stop takes every app back and the switch turns the session off', async () => {
    const mux = createMockMux({ computer: 'controlling' });
    expect((await mux.computer.getState()).lock?.conversationId).toBe(MOCK_COMPUTER_CONVERSATION_ID);
    await mux.computer.stop(MOCK_COMPUTER_CONVERSATION_ID);
    let s = (await mux.projects.summaries()).find((x) => x.conversation.id === MOCK_COMPUTER_CONVERSATION_ID)!;
    expect(s.live?.computer).toMatchObject({ phase: 'idle', grants: [], holdsLock: false });
    expect((await mux.computer.getState()).lock).toBeUndefined();
    await mux.conversations.setComputer(MOCK_COMPUTER_CONVERSATION_ID, false);
    s = (await mux.projects.summaries()).find((x) => x.conversation.id === MOCK_COMPUTER_CONVERSATION_ID)!;
    expect(s.conversation.computer).toBeUndefined();
    expect(s.live?.computer).toBeUndefined();
  });

  it('rules: a never-listed app can’t get one; an owner never and an allow can', async () => {
    const mux = createMockMux({});
    const settingsApp = { bundleId: 'com.apple.systempreferences', teamId: null, name: 'System Settings' };
    await expect(mux.computer.setRule(settingsApp, { mode: 'allow', level: 'see' })).rejects.toThrow('System Settings is never available');
    const notes = { bundleId: 'com.apple.Notes', teamId: null, name: 'Notes' };
    expect((await mux.computer.setRule(notes, { mode: 'never' })).find((r) => r.app.bundleId === 'com.apple.Notes')?.mode).toBe('never');
    expect((await mux.computer.setRule(notes, null)).find((r) => r.app.bundleId === 'com.apple.Notes')).toBeUndefined();
  });

  it('a click card offers Click; Accessibility is asked for the helper, and a moment later clicks can go', async () => {
    const mux = createMockMux({ computer: 'card-click' });
    const live = (await mux.projects.summaries()).find((x) => x.conversation.id === MOCK_COMPUTER_CONVERSATION_ID)!.live!;
    expect(live.pendingPermissions[0]!.computer).toMatchObject({ asked: 'click', options: ['see', 'click'] });
    expect(await mux.computer.getState()).toMatchObject({ accessibility: 'denied', click: 'accessibility' });
    vi.useFakeTimers();
    try {
      await mux.computer.requestPermission('accessibility');
      await vi.advanceTimersByTimeAsync(1_600);
    } finally {
      vi.useRealTimers();
    }
    expect(await mux.computer.getState()).toMatchObject({ accessibility: 'granted', postEvents: 'granted', click: 'ready' });
  });

  it('the helper runs only once setup installed it in ~/Applications, and Remove un-does setup', async () => {
    const mux = createMockMux({ computer: 'setup' });
    expect((await mux.computer.getState()).helper).toMatchObject({ location: '~/Applications/MuxCode Computer Helper.app', install: 'missing' });
    expect((await mux.computer.startHelper()).helper).toMatchObject({ phase: 'error', install: 'missing' });
    expect((await mux.computer.installHelper()).helper).toMatchObject({ phase: 'ready', install: 'current' });
    const removed = await mux.computer.removeHelper();
    expect(removed).toMatchObject({ enabled: false, setupDone: false, helper: { phase: 'off', install: 'missing' } });
    expect((await mux.app.getInfo()).settings).toMatchObject({ computerControl: false, computerSetupDone: false });
  });
});
