// @vitest-environment jsdom
// The project tear-off and the other ways the main window opens a project's window (DESIGN §6.21, ARCHITECTURE §6.2 "Project windows in
// the renderer"): a project's sidebar group header dragged out (lib/tearOff.ts startProjectDrag / endProjectDrag) carries only the project,
// with its ghost card as the image, and dims its group; the drop zone over the content area says the project moves with its sessions and
// opens its window under the pointer; a drag let go outside the window opens it there, one let go over the window asks and opens nothing;
// dropGuard takes a project drag everywhere, as a session's; projectPopOutBlocker greys the group menu's Open in New Window and refuses the
// drag, saying why; and a new session made in the main window for a project that is out raises that project's window at it. jsdom has no
// DragEvent: the events here are MouseEvents carrying a stand-in DataTransfer. Against the mock backend, placeholder data.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandoffDraftCarry } from '@shared/sessionWindows';
import type { Conversation, HandoffPreview, SessionSummary } from '@shared/models';
import App from '../../../../src/renderer/src/App';
import { NewSessionPopover } from '../../../../src/renderer/src/components/home/NewSessionPopover';
import { Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import { resetSaveFirstForTests, SaveFirstDialog } from '../../../../src/renderer/src/components/windows/SaveFirstDialog';
import { ProjectTearOffGhost } from '../../../../src/renderer/src/components/windows/TearOffGhost';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { installDropGuard } from '../../../../src/renderer/src/lib/dropGuard';
import { INTERNAL_DRAG_TYPE, PROJECT_DRAG_TYPE, SESSION_DRAG_TYPE } from '../../../../src/renderer/src/lib/fileDrop';
import { projectPopOutBlocker } from '../../../../src/renderer/src/lib/projectWindows';
import { GHOST_HOLD, resetTearOffForTests } from '../../../../src/renderer/src/lib/tearOff';
import { setWindowModeForTests } from '../../../../src/renderer/src/lib/windowMode';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { useHandoffStore } from '../../../../src/renderer/src/state/handoffStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { resetWindowsStoreForTests, useWindowsStore } from '../../../../src/renderer/src/state/windowsStore';
import { seedStores, stubDom, tick } from '../home/fixtures';
import { resetSessionStore } from '../session/fixtures';

// App can mount a terminal dock: xterm measures the display through window.matchMedia, which jsdom lacks (as in tearOff.test.tsx).
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const HARBOR = 'proj-harbor';
const TEMPO = 'proj-tempo';
const HARBOR_PATH = '/Users/alex/Projects/harbor';
const CARER = 'conv-carer-home';   // Harbor, in the project's folder
// Harbor's sessions in the mock's list order, its routine run left out (the sidebar lists that under Routines).
const HARBOR_TITLES = ['Carer home layout pass', 'Availability sync fix', 'Routine editor work', 'Onboarding copy pass'];

interface FakeDataTransfer {
  data: Map<string, string>;
  readonly types: string[];
  setData(type: string, value: string): void;
  getData(type: string): string;
  clearData(type?: string): void;
  setDragImage: ReturnType<typeof vi.fn>;
  effectAllowed: string;
  dropEffect: string;
}

function dataTransfer(): FakeDataTransfer {
  const data = new Map<string, string>();
  return {
    data,
    get types() { return [...data.keys()]; },
    setData: (type, value) => void data.set(type, value),
    getData: (type) => data.get(type) ?? '',
    clearData: (type) => (type ? void data.delete(type) : data.clear()),
    setDragImage: vi.fn(),
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
  };
}

function drag(target: Element, type: string, dt: FakeDataTransfer, init: MouseEventInit = {}): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'dataTransfer', { value: dt });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

const group = (projectId: string) => document.querySelector<HTMLElement>(`[data-project-group="${projectId}"]`)!;
const header = (projectId: string) => group(projectId).querySelector<HTMLElement>('[data-sidebar-item="group"]')!;

/** Starts dragging the project's header, and lets the zone and the hint appear. */
async function startDrag(projectId: string): Promise<FakeDataTransfer> {
  const dt = dataTransfer();
  drag(header(projectId), 'dragstart', dt);
  await act(tick);
  return dt;
}

/** Harbor's carer session hands off, its handoff being submitted: it cannot move, so neither can Harbor. */
function handoffSubmitting(): void {
  useHandoffStore.getState().restore(CARER, handoff());
  useHandoffStore.setState({ draft: { ...useHandoffStore.getState().draft!, submit: 'submitting' } });
}

let uninstallGuard: (() => void) | undefined;
beforeAll(stubDom);
beforeEach(() => {
  window.localStorage.clear();
  setWindowModeForTests({ kind: 'main' });
  window.history.replaceState(null, '', '/#/home');
  seedStores();
  resetWindowsStoreForTests();
  useWindowsStore.getState().apply({ popped: [], handover: [], projects: [] });
  useHandoffStore.setState({ draft: null, modeRequests: {} });
  useEditorStore.setState({ byCwd: {} });
  resetTearOffForTests();
  resetSaveFirstForTests();
  uninstallGuard = installDropGuard();
});
afterEach(() => {
  uninstallGuard?.();
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  resetTearOffForTests();
  useUiStore.getState().closeAllOverlays();
});
afterAll(() => {
  setWindowModeForTests(undefined);
  window.history.replaceState(null, '', '/');
});

describe('dragging a project’s group header out of the main window', () => {
  it('carries only the project, shows its ghost card with its name and first four sessions, and dims its group a moment later', async () => {
    // A fifth session of Harbor, last in the list: the ghost's mini sidebar shows the first four.
    const s = useProjectsStore.getState();
    const onboarding = s.summaries.find((x) => x.conversation.id === 'conv-onboarding-copy')!;
    const fifth: SessionSummary = { ...onboarding, conversation: { ...onboarding.conversation, id: 'conv-berth-pricing', title: 'Berth pricing review' } };
    useProjectsStore.setState({ summaries: [...s.summaries, fifth] });
    const popOutProject = vi.spyOn(api.windows, 'popOutProject');
    render(<><Sidebar /><ProjectTearOffGhost /></>);
    expect(header(HARBOR).getAttribute('draggable')).toBe('true');

    const dt = dataTransfer();
    dt.setData('text/plain', 'Harbor');   // whatever Chromium might have put there first
    dt.setData('text/uri-list', 'file:///Users/alex/Projects/harbor');
    drag(header(HARBOR), 'dragstart', dt);
    expect(dt.types.sort()).toEqual([INTERNAL_DRAG_TYPE, PROJECT_DRAG_TYPE].sort());
    expect(dt.getData(PROJECT_DRAG_TYPE)).toBe(HARBOR);
    expect(dt.effectAllowed).toBe('move');

    const ghost = document.querySelector<HTMLElement>('[data-tearoff-project-ghost]')!;
    expect(ghost.dataset.tearoffProjectGhost).toBe(HARBOR);
    expect(ghost.style.width).toBe('240px');
    expect(ghost.style.height).toBe('150px');
    expect(ghost.className).toContain('left-[-10000px]');   // rendered for the image, never on screen
    expect(ghost.textContent).toContain('Harbor');
    for (const title of HARBOR_TITLES) expect(ghost.textContent).toContain(title);
    expect(ghost.textContent).not.toContain('Berth pricing review');
    expect(ghost.textContent).not.toContain('Morning PR summary');   // its routine run is not one of its sessions here
    expect(ghost.textContent).not.toContain('Weekly repeat rules');  // Tempo's
    expect(dt.setDragImage).toHaveBeenCalledWith(ghost, GHOST_HOLD.x, GHOST_HOLD.y);

    // Not in dragstart itself: changing the page as a drag starts can end it in Chromium.
    expect(useUiStore.getState().projectDrag).toBeNull();
    expect(group(HARBOR).className).not.toContain('opacity-55');
    await act(tick);
    expect(useUiStore.getState().projectDrag).toEqual({ projectId: HARBOR });
    expect(group(HARBOR).className).toContain('opacity-55');
    expect(group(TEMPO).className).not.toContain('opacity-55');
    expect(screen.getByTestId('tearoff-hint').textContent).toBe('Drop outside the window to open it on its own');

    dt.dropEffect = 'move';   // taken somewhere in MuxCode
    drag(header(HARBOR), 'dragend', dt);
    await act(tick);
    expect(useUiStore.getState().projectDrag).toBeNull();
    expect(document.querySelector('[data-tearoff-project-ghost]')).toBeNull();
    expect(group(HARBOR).className).not.toContain('opacity-55');
    expect(screen.queryByTestId('tearoff-hint')).toBeNull();
    expect(popOutProject).not.toHaveBeenCalled();
  });

  it('shows the drop zone for the project, and a drop on it opens the project’s window under the pointer', async () => {
    const popOutProject = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    render(<App />);
    await screen.findByTestId('sidebar');
    const dt = await startDrag(HARBOR);
    const zone = screen.getByTestId('tearoff-drop-zone');
    expect(zone.textContent).toContain('Drop here to open in a new window');
    expect(zone.textContent).toContain('“Harbor” moves with its sessions: their chats, files, terminals and browsers');
    const over = drag(zone, 'dragover', dt);
    expect(over.defaultPrevented).toBe(true);
    expect(dt.dropEffect).toBe('move');
    const drop = drag(zone, 'drop', dt);
    expect(drop.defaultPrevented).toBe(true);
    await act(tick);
    expect(popOutProject).toHaveBeenCalledTimes(1);
    const [id, o] = popOutProject.mock.calls[0]!;
    expect(id).toBe(HARBOR);
    expect(o).toMatchObject({ at: 'cursor' });
    expect(o).not.toHaveProperty('outside');   // the zone is inside the window: no "outside" check
    drag(header(HARBOR), 'dragend', dt);   // dropEffect 'move': the zone took it
    await act(tick);
    expect(popOutProject).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('tearoff-drop-zone')).toBeNull();
  });
});

describe('a project drag let go where nothing took it (endProjectDrag)', () => {
  it('outside the window: main opens the project’s window under the pointer, if the pointer is outside this window', async () => {
    const popOutProject = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    render(<Sidebar />);
    const dt = await startDrag(HARBOR);
    dt.dropEffect = 'none';
    drag(header(HARBOR), 'dragend', dt, { clientX: -40, clientY: 200 });
    await act(tick);
    expect(popOutProject).toHaveBeenCalledTimes(1);
    expect(popOutProject.mock.calls[0]![0]).toBe(HARBOR);
    expect(popOutProject.mock.calls[0]![1]).toMatchObject({ at: 'cursor', outside: true });
    expect(popOutProject.mock.calls[0]![1]).not.toHaveProperty('pointerLeft');   // this window's own reading is never sent
    expect(useUiStore.getState().projectDrag).toBeNull();
  });

  it('over this window (or Esc) with unsaved Files edits in its folder: nothing is asked and nothing opens', async () => {
    useEditorStore.setState({ byCwd: { [HARBOR_PATH]: { tabs: [{ path: 'src/app.ts', status: 'ready', dirty: true, saving: false }], active: 'src/app.ts' } } });
    const popOutProject = vi.spyOn(api.windows, 'popOutProject').mockResolvedValue({ opened: true });
    render(<TooltipProvider><Sidebar /><SaveFirstDialog /></TooltipProvider>);
    const dt = await startDrag(HARBOR);
    dt.dropEffect = 'none';
    drag(header(HARBOR), 'dragend', dt, { clientX: 120, clientY: 300 });
    await act(tick);
    await act(tick);
    expect(screen.queryByTestId('save-first-save')).toBeNull();
    expect(screen.queryByText(/before moving Harbor to its own window/)).toBeNull();
    expect(popOutProject).not.toHaveBeenCalled();
  });
});

describe('dropGuard and a project drag', () => {
  it('takes it everywhere in the window, a text field included, as it takes a session drag', () => {
    const field = document.createElement('textarea');
    const pane = document.createElement('div');
    document.body.append(field, pane);
    try {
      for (const type of [PROJECT_DRAG_TYPE, SESSION_DRAG_TYPE]) {
        for (const target of [pane, field]) {
          const dt = dataTransfer();
          dt.setData(type, type === PROJECT_DRAG_TYPE ? HARBOR : CARER);
          const over = drag(target, 'dragover', dt);
          expect(over.defaultPrevented).toBe(true);
          expect(dt.dropEffect).toBe('move');
          expect(drag(target, 'drop', dt).defaultPrevented).toBe(true);
        }
      }
      // Plain text dragged into a text field keeps its default (it is inserted): the guard tells the two apart.
      const text = dataTransfer();
      text.setData('text/plain', 'Harbor');
      expect(drag(field, 'dragover', text).defaultPrevented).toBe(false);
    } finally {
      field.remove();
      pane.remove();
    }
  });
});

describe('a project that cannot move (projectPopOutBlocker)', () => {
  it('in the preview mock says it is not available there; with a session’s handoff submitting, to wait for it', () => {
    expect(projectPopOutBlocker(HARBOR, true)).toBe('Not available in the preview');
    expect(projectPopOutBlocker(HARBOR)).toBeUndefined();
    handoffSubmitting();
    expect(projectPopOutBlocker(HARBOR)).toBe('Wait for the handoff to finish');
    expect(projectPopOutBlocker(TEMPO)).toBeUndefined();   // another project's sessions are not in the way
  });

  it('greys its group menu’s Open in New Window, the line saying why', async () => {
    handoffSubmitting();
    const popOutProject = vi.spyOn(api.windows, 'popOutProject');
    render(<TooltipProvider><Sidebar /></TooltipProvider>);
    fireEvent.contextMenu(header(HARBOR));
    const item = (await screen.findByText('Open in New Window')).closest<HTMLElement>('[role="menuitem"]')!;
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.hasAttribute('data-disabled')).toBe(true);
    expect(within(item).getByText('Wait for the handoff to finish')).toBeTruthy();
    expect(within(item).queryByText('Its sessions go with it: chats, files, terminals and browsers')).toBeNull();
    fireEvent.click(item);
    await act(tick);
    expect(popOutProject).not.toHaveBeenCalled();
  });

  it('refuses a drag of its header, and says why', async () => {
    handoffSubmitting();
    useAppStore.setState({ notices: [] });
    render(<><Sidebar /><ProjectTearOffGhost /></>);
    const dt = dataTransfer();
    const e = drag(header(HARBOR), 'dragstart', dt);
    expect(e.defaultPrevented).toBe(true);
    expect(dt.types).not.toContain(PROJECT_DRAG_TYPE);
    expect(document.querySelector('[data-tearoff-project-ghost]')).toBeNull();
    await act(tick);
    expect(useUiStore.getState().projectDrag).toBeNull();
    expect(group(HARBOR).className).not.toContain('opacity-55');
    expect(useAppStore.getState().notices.at(-1)?.message).toBe('Wait for the handoff to finish');
  });
});

describe('a new session made in the main window for a project that is out', () => {
  const created = { id: 'conv-new', projectId: HARBOR, title: 'Tide tables' } as Conversation;

  async function createFromPopover(projectId: string): Promise<void> {
    render(<NewSessionPopover projectId={projectId} open onOpenChange={() => {}} />);
    await act(tick);
    await act(tick);
    fireEvent.keyDown(await screen.findByLabelText('Session name'), { key: 'Enter', metaKey: true });
    await act(tick);
    await act(tick);
  }

  it('raises the project’s window at it, rather than opening it in the main window', async () => {
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [HARBOR] });
    vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    const popOut = vi.spyOn(api.windows, 'popOut');
    await createFromPopover(HARBOR);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledWith('conv-new', undefined);
    expect(popOut).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#/home');
    expect(useUiStore.getState().route).toEqual({ name: 'home' });
    expect(useUiStore.getState().composerFocusRequest).toBeNull();   // the project window's composer, not one here
  });

  it('for a project the main window holds, it opens here as before and raises nothing', async () => {
    useWindowsStore.getState().apply({ popped: [], handover: [], projects: [TEMPO] });
    vi.spyOn(api.conversations, 'create').mockResolvedValue(created);
    const focus = vi.spyOn(api.windows, 'focus').mockResolvedValue(true);
    await createFromPopover(HARBOR);
    expect(focus).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#/s/conv-new');
  });
});

// --- helpers ------------------------------------------------------------------------------------------------------------------------

function handoff(o: Partial<HandoffDraftCarry> = {}): HandoffDraftCarry {
  return {
    toAccountId: 'acc-claude', status: 'ready', mode: 'summary', modeTouched: true,
    included: { objective: true, conversation: true, files: false, working_tree: true, decisions: true, tasks: true },
    sections: { project: 'Harbor', objective: 'Fix the carer home layout', decisions: '', next: 'Run the snapshot tests' },
    sectionsEdited: true, generatedBy: 'local', generatedAt: 1, acknowledgeCrossOrg: false, contextOpen: false,
    preview: { fromAccountId: 'acc-claude-work', toAccountId: 'acc-claude', recommendedMode: 'summary', package: { items: [], sections: { project: '', objective: '', decisions: '', next: '' }, wordCount: 0, generatedBy: 'local', generatedAt: 0 } } as unknown as HandoffPreview,
    ...o,
  };
}
