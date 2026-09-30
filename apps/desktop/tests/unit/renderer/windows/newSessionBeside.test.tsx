// @vitest-environment jsdom
// A new session started in a session window (⌘⇧N, its palette, File › New Session) opens in a window of its own beside that one, on the
// same desktop (DESIGN §6.20, owner question 6), never in the main window; the main window keeps opening a new session in itself.
// Against the mock backend, placeholder data.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@shared/models';
import { NewSessionPopover } from '../../../../src/renderer/src/components/home/NewSessionPopover';
import { api } from '../../../../src/renderer/src/lib/api';
import { runShortcut } from '../../../../src/renderer/src/lib/shortcuts';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { resetWindowsStoreForTests } from '../../../../src/renderer/src/state/windowsStore';
import { seedStores, stubDom, tick } from '../home/fixtures';

const OWN = 'conv-carer-home';   // the session this window holds (Harbor)
const created = { id: 'conv-new', projectId: 'proj-harbor', title: 'Availability calendar sync' } as Conversation;

beforeAll(stubDom);
beforeEach(() => {
  seedStores();
  resetWindowsStoreForTests();
  setWindowModeForTests({ kind: 'session', conversationId: OWN });
  window.history.replaceState(null, '', `/?popout=${OWN}#/s/${OWN}`);
  useUiStore.setState({ route: { name: 'session', conversationId: OWN, tab: 'chat' } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

async function createFromPopover(): Promise<ReturnType<typeof vi.fn>> {
  const onOpenChange = vi.fn();
  render(<NewSessionPopover projectId="proj-harbor" open onOpenChange={onOpenChange} />);
  await act(tick);
  await act(tick);
  fireEvent.keyDown(await screen.findByLabelText('Session name'), { key: 'Enter', metaKey: true });
  await act(tick);
  await act(tick);
  return onOpenChange;
}

describe('a new session from a session window', () => {
  it('⌘⇧N asks for a session of this window’s project, whatever else was selected', () => {
    const own = useProjectsStore.getState().summaries.find((s) => s.conversation.id === OWN)!.conversation.projectId;
    const other = useProjectsStore.getState().projects.find((p) => p.id !== own)!.id;
    useProjectsStore.setState({ selectedProjectId: other });
    runShortcut('newSession');
    expect(useUiStore.getState().newSession).toEqual({ projectId: own });
  });

  it('opens in a window of its own beside this one, carrying nothing; this window stays on its session and main is not raised', async () => {
    vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const popOut = vi.spyOn(api.windows, 'popOut').mockResolvedValue({ opened: true });
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue();
    const onOpenChange = await createFromPopover();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(popOut).toHaveBeenCalledTimes(1);
    expect(popOut).toHaveBeenCalledWith('conv-new', { near: 'self' });
    expect(showMain).not.toHaveBeenCalled();
    expect(window.location.hash).toBe(`#/s/${OWN}`);
    expect(useUiStore.getState().composerFocusRequest).toBeNull();   // the new window's composer, not one here
  });

  it('when it cannot open there, the main window shows it instead', async () => {
    vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const showMain = vi.spyOn(api.windows, 'showMain').mockResolvedValue();
    vi.spyOn(api.windows, 'popOut').mockRejectedValueOnce(new Error('MuxCode is quitting'));
    await createFromPopover();
    expect(showMain).toHaveBeenCalledWith({ hash: '#/s/conv-new' });
    cleanup();
    showMain.mockClear();
    vi.spyOn(api.windows, 'popOut').mockResolvedValueOnce({ opened: false });
    await createFromPopover();
    expect(showMain).toHaveBeenCalledWith({ hash: '#/s/conv-new' });
  });
});

describe('a new session from the main window', () => {
  it('opens in the main window, as before: no window is asked for', async () => {
    setWindowModeForTests({ kind: 'main' });
    window.history.replaceState(null, '', '/#/home');
    vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const popOut = vi.spyOn(api.windows, 'popOut');
    await createFromPopover();
    expect(popOut).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#/s/conv-new');
    expect(useUiStore.getState().composerFocusRequest).toMatchObject({ conversationId: 'conv-new' });
  });
});
