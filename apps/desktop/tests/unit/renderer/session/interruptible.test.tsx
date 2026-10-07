// @vitest-environment jsdom
// Session › Interrupt follows the session on this window's screen (§5.10, DESIGN §6.20): enabled while its turn runs, greyed when nothing
// runs — an interrupt stops the turn only, never background agents (§5.8, TF 5.8). Placeholder data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState } from '@shared/models';
import { api } from '../../../../src/renderer/src/lib/api';
import { followInterruptible } from '../../../../src/renderer/src/lib/bootstrap';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { resetSessionStore } from './fixtures';

const ID = 'conv-carer-home';
const initialUi = useUiStore.getState();
const live = (phase: LiveSessionState['phase']): LiveSessionState => ({
  conversationId: ID, phase, mode: 'chat', accountId: 'acc-work', permissionMode: 'default', pendingPermissions: [],
});
const at = (phase: LiveSessionState['phase']) => useSessionStore.setState({ sessions: { [ID]: { status: 'ready', items: [], index: {}, live: live(phase) } } });

beforeEach(() => resetSessionStore());
afterEach(() => {
  vi.restoreAllMocks();
  useUiStore.setState(initialUi, true);
  resetWindowsStoreForTests();
});

describe('Session › Interrupt', () => {
  it('is enabled while the on-screen session runs a turn, once per change, and not for another route', () => {
    const set = vi.spyOn(api.windows, 'setInterruptible').mockResolvedValue(undefined);
    useUiStore.setState({ route: { name: 'session', conversationId: ID, tab: 'chat' } });
    at('idle');
    const stop = followInterruptible();
    expect(set).not.toHaveBeenCalled();
    at('running');
    at('requires_action');
    expect(set.mock.calls).toEqual([[true]]);
    at('idle');   // a background agent may still run: nothing for Interrupt to stop
    expect(set.mock.calls).toEqual([[true], [false]]);
    at('running');
    useUiStore.setState({ route: { name: 'home' } });
    expect(set.mock.calls).toEqual([[true], [false], [true], [false]]);
    stop();
  });

  it('goes off when the running session pops out of this window into its own (§6.20)', () => {
    const set = vi.spyOn(api.windows, 'setInterruptible').mockResolvedValue(undefined);
    useUiStore.setState({ route: { name: 'session', conversationId: ID, tab: 'chat' } });
    at('running');
    const stop = followInterruptible();
    expect(set.mock.calls).toEqual([[true]]);
    useWindowsStore.setState({ popped: [ID] });
    expect(set.mock.calls).toEqual([[true], [false]]);
    stop();
  });
});
