// @vitest-environment jsdom
// The routine dialog's Project select (DESIGN §6.11 · ARCHITECTURE §6): MuxCode's projects, then "On this Mac" folders that are not projects
// yet (recent repositories), then "Choose a folder…" and "Clone a repository…". A folder is added (projects.add) only when the routine is
// created; a clone goes through the New project dialog stacked on the routine dialog (locked to cloning), which hands the project back
// instead of navigating and focus back to the Project select. A running save can't be dismissed, and one the dialog outlived stays out
// of the reopened form. Select's action rows run only from the open list, never from typeahead on the closed trigger. A Grok account
// is listed disabled with why (no routine runs on one in v1, ARCHITECTURE §2e) and never preselected.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, RecentRepo } from '@shared/models';
import { GROK_NO_ROUTINES } from '@shared/providers';
import type { RoutineInput, RoutineView } from '@shared/routines';
import { NewWorkspaceDialog } from '../../../../src/renderer/src/components/home/NewWorkspaceDialog';
import { useNewProjectDraft } from '../../../../src/renderer/src/components/home/projectActions';
import { RoutineDialog } from '../../../../src/renderer/src/components/routines/RoutineDialog';
import { Select } from '../../../../src/renderer/src/components/ui/Select';
import { api } from '../../../../src/renderer/src/lib/api';
import { MOCK_ACCOUNT_IDS, MOCK_GROK_ACCOUNT_ID, MOCK_HOME, MOCK_PROJECT_IDS } from '../../../../src/renderer/src/mock/data';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { seedStores, stubDom, tick } from './fixtures';

const ORBIT = `${MOCK_HOME}/Projects/orbit`;
const orbit: Project = { id: 'proj-orbit', name: 'orbit', path: ORBIT, addedAt: 0 };

const repo = (name: string): RecentRepo => ({ path: `${MOCK_HOME}/Projects/${name}`, name });

function routineView(input: RoutineInput, o: Partial<RoutineView> = {}): RoutineView {
  return { ...input, id: 'r-new', createdAt: 0, updatedAt: 0, runs: [], ...o };
}

const projectPicker = () => screen.getByRole('combobox', { name: 'Project' });
const saveButton = () => screen.getByTestId('routine-save') as HTMLButtonElement;
const hint = () => screen.queryByTestId('routine-new-project');

/** Radix Select in jsdom: pointerDown then click opens it. */
async function openProjects(): Promise<void> {
  const trigger = projectPicker();
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);
  });
}

async function pickProject(option: string): Promise<void> {
  await openProjects();
  const item = await screen.findByRole('option', { name: option });
  await act(async () => {
    fireEvent.click(item);
  });
  await act(tick);
}

function fillForm(name = 'Nightly dependency check'): void {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'List outdated dependencies.' } });
}

async function renderNew(onClose = vi.fn()) {
  render(<RoutineDialog open onClose={onClose} />);
  await act(tick);
  fillForm();
  return onClose;
}

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A keystroke on the focused element; Radix listens on the document for Esc. */
const press = (key: string, target: Element = document.activeElement ?? document.body) => fireEvent.keyDown(target, { key });
/** A mouse click outside every dialog (Radix's modal dialog dismisses on the click that follows the pointerdown). */
function clickOutside(): void {
  fireEvent.pointerDown(document.body, { button: 0, pointerType: 'mouse' });
  fireEvent.click(document.body);
}

describe('RoutineDialog › Project', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/routines';
    useNewProjectDraft.getState().setUrl(undefined);
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lists the projects, then up to 8 recent folders that are not projects yet, then Choose a folder… and Clone a repository…', async () => {
    const fresh = ['atlas', 'beacon', 'cobalt', 'delta', 'ember', 'fjord', 'garnet', 'harrow', 'indigo', 'juniper'].map(repo);
    // The mock's recent repositories are the four projects' folders: they stay out of "On this Mac".
    useProjectsStore.setState((s) => ({ recentRepos: [...s.recentRepos, ...fresh] }));
    await renderNew();
    await openProjects();

    const projects = screen.getByRole('group', { name: 'Projects' });
    expect(within(projects).getAllByRole('option').map((o) => o.textContent)).toEqual(['Harbor', 'Tempo', 'Lumen Studio', 'Nimbus API']);
    const onMac = screen.getByRole('group', { name: 'On this Mac' });
    const folders = within(onMac).getAllByRole('option');
    expect(folders).toHaveLength(8);
    expect(folders[0]!.textContent).toBe('atlas~/Projects/atlas');
    expect(folders.map((o) => o.textContent)).not.toContain('harbor~/Projects/harbor');
    const all = screen.getAllByRole('option').map((o) => o.textContent);
    expect(all.slice(-2)).toEqual(['Choose a folder…', 'Clone a repository…']);

    // A recent folder is pending: the trigger names it and the hint says it is added on Create.
    await act(async () => {
      fireEvent.click(within(onMac).getByRole('option', { name: 'beacon' }));
    });
    expect(projectPicker().textContent).toContain('beacon');
    expect(hint()?.textContent).toBe('“beacon” will be added to MuxCode when you create the routine.');
  });

  it('loads the recent repositories on open when they are not loaded yet', async () => {
    useProjectsStore.setState((s) => ({ recentRepos: [], status: { ...s.status, recentRepos: 'idle' } }));
    const recent = vi.spyOn(api.projects, 'recentRepos').mockResolvedValue([repo('orbit')]);
    await renderNew();
    expect(recent).toHaveBeenCalledTimes(1);
    await openProjects();
    expect(within(screen.getByRole('group', { name: 'On this Mac' })).getByRole('option', { name: 'orbit' })).toBeTruthy();
  });

  it('a chosen folder waits for Create: then projects.add, then routines.create with the new project', async () => {
    vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(ORBIT);
    const add = vi.spyOn(api.projects, 'add').mockResolvedValue(orbit);
    const create = vi.spyOn(api.routines, 'create').mockImplementation(async (input) => routineView(input));
    const onClose = await renderNew();

    await pickProject('Choose a folder…');
    expect(projectPicker().textContent).toContain('orbit');
    expect(hint()?.textContent).toBe('“orbit” will be added to MuxCode when you create the routine.');
    expect(hint()?.getAttribute('title')).toBe('~/Projects/orbit');
    expect(add).not.toHaveBeenCalled();
    expect(useProjectsStore.getState().projects.some((p) => p.id === orbit.id)).toBe(false);

    fireEvent.click(saveButton());
    await act(tick);
    await act(tick);
    expect(add).toHaveBeenCalledWith(ORBIT);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-orbit', name: 'Nightly dependency check' }));
    expect(add.mock.invocationCallOrder[0]!).toBeLessThan(create.mock.invocationCallOrder[0]!);
    expect(useProjectsStore.getState().projects.some((p) => p.id === orbit.id)).toBe(true);
    expect(onClose).toHaveBeenCalled();
  });

  it('a failing add is an error notice; the dialog stays open and no routine is created', async () => {
    vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(ORBIT);
    const add = vi.spyOn(api.projects, 'add').mockRejectedValue(new Error('Not a folder'));
    const create = vi.spyOn(api.routines, 'create');
    const onClose = await renderNew();

    await pickProject('Choose a folder…');
    fireEvent.click(saveButton());
    await act(tick);
    await act(tick);
    expect(add).toHaveBeenCalledWith(ORBIT);
    expect(create).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'error', message: "Couldn't add the project", detail: 'Not a folder' });
    expect(screen.getByRole('dialog', { name: 'New routine' })).toBeTruthy();
    expect(hint()).not.toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it('Cancel adds nothing', async () => {
    vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(ORBIT);
    const add = vi.spyOn(api.projects, 'add');
    const onClose = await renderNew();
    await pickProject('Choose a folder…');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(tick);
    expect(onClose).toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it("choosing a project's folder selects that project; cancelling the picker keeps the selection", async () => {
    const pick = vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(`${MOCK_HOME}/Projects/tempo/`);
    const add = vi.spyOn(api.projects, 'add');
    const create = vi.spyOn(api.routines, 'create').mockImplementation(async (input) => routineView(input));
    await renderNew();
    expect(projectPicker().textContent).toContain('Harbor');

    await pickProject('Choose a folder…');
    expect(projectPicker().textContent).toContain('Tempo');
    expect(hint()).toBeNull();

    pick.mockResolvedValue(null);
    await pickProject('Choose a folder…');
    expect(projectPicker().textContent).toContain('Tempo');

    // A pending folder survives a cancelled picker too.
    pick.mockResolvedValueOnce(ORBIT);
    await pickProject('Choose a folder…');
    await pickProject('Choose a folder…');
    expect(projectPicker().textContent).toContain('orbit');
    // …and picking a project again drops it.
    await pickProject('Tempo');
    expect(hint()).toBeNull();

    fireEvent.click(saveButton());
    await act(tick);
    expect(add).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: MOCK_PROJECT_IDS.tempo, accountId: MOCK_ACCOUNT_IDS.work }));
  });

  it('Clone a repository… opens New project on the clone tab over the dialog; the clone becomes the routine\'s project without navigating', async () => {
    const cloned: Project = { id: 'proj-nimbus-web', name: 'nimbus-web', path: `${MOCK_HOME}/Projects/nimbus-web`, addedAt: 0 };
    const clone = vi.spyOn(api.projects, 'clone').mockResolvedValue(cloned);
    const add = vi.spyOn(api.projects, 'add');
    const create = vi.spyOn(api.routines, 'create').mockImplementation(async (input) => routineView(input));
    const onClose = await renderNew();

    await pickProject('Clone a repository…');
    const newProject = await screen.findByRole('dialog', { name: 'New project', description: 'Clone a repository to this Mac.' });
    expect(screen.getByRole('dialog', { name: 'New routine', hidden: true })).toBeTruthy();
    // Locked to cloning: its Add a folder would add a folder right away, before the routine's Create / Save.
    expect(within(newProject).queryByRole('radiogroup')).toBeNull();
    expect(within(newProject).queryByRole('radio', { name: 'Add a folder' })).toBeNull();
    // The Select closing does not pull focus back to its trigger under the new dialog.
    await act(tick);
    expect(document.activeElement).toBe(within(newProject).getByRole('textbox', { name: 'Git URL' }));
    fireEvent.change(within(newProject).getByRole('textbox', { name: 'Git URL' }), { target: { value: 'git@git.example.com:acme/nimbus-web.git' } });
    fireEvent.click(within(newProject).getByRole('button', { name: /Clone and add/ }));
    await act(tick);
    await act(tick);

    expect(clone).toHaveBeenCalledWith('git@git.example.com:acme/nimbus-web.git', `${MOCK_HOME}/Projects`);
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();
    expect(window.location.hash).toBe('#/routines');
    expect(useUiStore.getState().route.name).not.toBe('workspace');
    expect(projectPicker().textContent).toContain('nimbus-web');
    expect(hint()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(projectPicker());

    fireEvent.click(saveButton());
    await act(tick);
    expect(add).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-nimbus-web' }));
  });

  it('closing the stacked New project with Cancel or Esc gives focus back to the Project select, not to <body>', async () => {
    const clone = vi.spyOn(api.projects, 'clone');
    const onClose = await renderNew();

    await pickProject('Clone a repository…');
    const newProject = await screen.findByRole('dialog', { name: 'New project' });
    await act(tick);
    fireEvent.click(within(newProject).getByRole('button', { name: 'Cancel' }));
    await act(tick);
    await act(tick);
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();
    expect(document.activeElement).toBe(projectPicker());

    await pickProject('Clone a repository…');
    await screen.findByRole('dialog', { name: 'New project' });
    await act(tick);
    press('Escape');
    await act(tick);
    await act(tick);
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New routine' })).toBeTruthy();
    expect(document.activeElement).toBe(projectPicker());
    expect(projectPicker().textContent).toContain('Harbor');
    expect(clone).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('typing on the closed Project select never runs an action: "c" no folder picker, "cl" no clone dialog', async () => {
    const pick = vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(ORBIT);
    await renderNew();
    const trigger = projectPicker();
    trigger.focus();
    press('c', trigger);
    await act(tick);
    press('l', trigger);
    await act(tick);
    expect(pick).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'New project' })).toBeNull();
    expect(trigger.textContent).toContain('Harbor');
    expect(hint()).toBeNull();
    // From the open list it still runs.
    await pickProject('Choose a folder…');
    expect(pick).toHaveBeenCalledTimes(1);
    expect(projectPicker().textContent).toContain('orbit');
  });

  it('with no projects at all a folder is enough; editing says Save', async () => {
    useProjectsStore.setState({ projects: [], recentRepos: [repo('orbit')] });
    const add = vi.spyOn(api.projects, 'add').mockResolvedValue(orbit);
    const create = vi.spyOn(api.routines, 'create').mockImplementation(async (input) => routineView(input));
    await renderNew();
    expect(projectPicker().textContent).toContain('Pick a project');
    expect(saveButton().disabled).toBe(true);
    await openProjects();
    expect(screen.queryByRole('group', { name: 'Projects' })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'orbit' }));
    });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await act(tick);
    await act(tick);
    expect(add).toHaveBeenCalledWith(ORBIT);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'proj-orbit' }));
    cleanup();

    const routine = routineView({
      name: 'Morning PR summary', prompt: 'Summarise the pull requests.', projectId: 'proj-orbit', accountId: MOCK_ACCOUNT_IDS.work,
      permissionMode: 'default', schedule: { kind: 'manual' }, enabled: true,
    }, { id: 'routine-pr-summary' });
    useProjectsStore.setState({ projects: [orbit], recentRepos: [repo('tempo-web')] });
    vi.spyOn(api.routines, 'update').mockImplementation(async (_id, patch) => ({ ...routine, ...patch }));
    render(<RoutineDialog open routine={routine} onClose={() => {}} />);
    await act(tick);
    await pickProject('tempo-web');
    expect(hint()?.textContent).toBe('“tempo-web” will be added to MuxCode when you save the routine.');
  });
});

describe('RoutineDialog › Model', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/routines';
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const modelPicker = () => screen.getByRole('combobox', { name: 'Model' });
  async function openModels(): Promise<string[]> {
    await act(async () => {
      fireEvent.pointerDown(modelPicker(), { button: 0, ctrlKey: false });
      fireEvent.click(modelPicker());
    });
    return screen.getAllByRole('option').map((o) => o.textContent ?? '');
  }
  async function editRoutine(model: string) {
    const routine = routineView({
      name: 'Nightly dependency check', prompt: 'List outdated dependencies.', projectId: MOCK_PROJECT_IDS.harbor, accountId: MOCK_ACCOUNT_IDS.claude,
      permissionMode: 'default', schedule: { kind: 'manual' }, enabled: true, model,
    }, { id: 'routine-deps' });
    const update = vi.spyOn(api.routines, 'update').mockImplementation(async (_id, patch) => ({ ...routine, ...patch }));
    render(<RoutineDialog open routine={routine} onClose={() => {}} />);
    await act(tick);
    return update;
  }

  it('a routine saved as opus[1m] shows as the Opus row of the 2.1.284 lineup, and saving keeps the stored string (--model gets it)', async () => {
    const update = await editRoutine('opus[1m]');
    // CLI 2.1.283 renamed `opus[1m]` "Opus (1M context)" to `opus` "Opus" (TF 5.6): the row is named, never a raw "opus[1m]" beside it.
    expect(modelPicker().textContent).toBe('Opus');
    expect(await openModels()).toEqual(['Account default', 'Opus', 'Fable', 'Sonnet', 'Haiku']);
    expect(screen.getByRole('option', { name: 'Opus' }).getAttribute('aria-selected')).toBe('true');
    // Picking the row it already shows changes nothing.
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Opus' }));
    });
    fireEvent.click(saveButton());
    await act(tick);
    expect(update).toHaveBeenCalledWith('routine-deps', expect.objectContaining({ model: 'opus[1m]' }));
  });

  it('a model the list lacks stays its own option, as typed; another row replaces the stored model', async () => {
    const update = await editRoutine('claude-opus-4-8');
    expect(modelPicker().textContent).toBe('claude-opus-4-8');
    expect(await openModels()).toEqual(['Account default', 'Opus', 'Fable', 'Sonnet', 'Haiku', 'claude-opus-4-8']);
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Sonnet' }));
    });
    fireEvent.click(saveButton());
    await act(tick);
    expect(update).toHaveBeenCalledWith('routine-deps', expect.objectContaining({ model: 'sonnet' }));
  });
});

describe('RoutineDialog › Account', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/routines';
    seedStores('grok');
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  /** The trigger, also while its list is open (Radix hides the rest of the page from the accessibility tree then). */
  const accountPicker = () => screen.getByRole('combobox', { name: 'Account', hidden: true });
  async function openAccounts(): Promise<void> {
    await act(async () => {
      fireEvent.pointerDown(accountPicker(), { button: 0, ctrlKey: false });
      fireEvent.click(accountPicker());
    });
  }

  it('a Grok account is listed disabled with why, and picking it changes nothing; the Claude ones stay choices', async () => {
    const create = vi.spyOn(api.routines, 'create');
    await renderNew();
    await openAccounts();
    const grok = screen.getByRole('option', { name: /grok-personal/ });
    expect(grok.getAttribute('aria-disabled')).toBe('true');
    expect(grok.textContent).toContain(GROK_NO_ROUTINES);
    expect(screen.getByRole('option', { name: 'claude-ops' }).hasAttribute('aria-disabled')).toBe(false);
    await act(async () => {
      fireEvent.click(grok);
    });
    await act(tick);
    expect(accountPicker().textContent).not.toContain('grok-personal');
    expect(create).not.toHaveBeenCalled();
  });

  it('never preselects one: with no default set and the Grok account listed first, the first Claude account is the default', async () => {
    const accounts = useAccountsStore.getState().accounts;
    useAccountsStore.setState({ accounts: [...accounts.filter((a) => a.id === MOCK_GROK_ACCOUNT_ID), ...accounts.filter((a) => a.id !== MOCK_GROK_ACCOUNT_ID)] });
    useProjectsStore.setState({ projects: useProjectsStore.getState().projects.map(({ defaultAccountId: _, ...p }) => p) });
    const { defaultAccountId: _, ...settings } = useAppStore.getState().settings!;
    useAppStore.setState({ settings });
    await renderNew();
    expect(accountPicker().textContent).toBe('claude');
    // With Grok accounts only there is nothing to preselect: Create waits for an account.
    cleanup();
    useAccountsStore.setState({ accounts: accounts.filter((a) => a.id === MOCK_GROK_ACCOUNT_ID) });
    await renderNew();
    expect(accountPicker().textContent).toBe('Pick an account');
    expect(saveButton().disabled).toBe(true);
  });

  it('never preselects a Grok account a stored default names (a later build, a raw client): the first Claude account instead', async () => {
    const accounts = useAccountsStore.getState().accounts;
    useAccountsStore.setState({ accounts: [...accounts.filter((a) => a.id === MOCK_GROK_ACCOUNT_ID), ...accounts.filter((a) => a.id !== MOCK_GROK_ACCOUNT_ID)] });
    useProjectsStore.setState({ projects: useProjectsStore.getState().projects.map((p) => ({ ...p, defaultAccountId: MOCK_GROK_ACCOUNT_ID })) });
    useAppStore.setState({ settings: { ...useAppStore.getState().settings!, defaultAccountId: MOCK_GROK_ACCOUNT_ID } });
    await renderNew();
    expect(accountPicker().textContent).toBe('claude');
  });
});

describe('RoutineDialog › saving', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/routines';
    useNewProjectDraft.getState().setUrl(undefined);
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('while a save runs, Cancel is disabled and Esc or an outside click leave the dialog open; it closes when the save is done', async () => {
    const onClose = await renderNew();
    // Idle, both dismiss (so the checks below are not vacuous).
    press('Escape');
    clickOutside();
    await act(tick);
    expect(onClose).toHaveBeenCalledTimes(2);
    onClose.mockClear();

    const created = deferred<RoutineView>();
    const create = vi.spyOn(api.routines, 'create').mockReturnValue(created.promise);
    fireEvent.click(saveButton());
    await act(tick);
    expect(create).toHaveBeenCalledTimes(1);
    expect(saveButton().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
    expect((projectPicker() as HTMLButtonElement).disabled).toBe(true);   // no folder picker or clone while the save uses the project
    press('Escape');
    clickOutside();
    await act(tick);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      created.resolve(routineView(create.mock.calls[0]![0]));
    });
    await act(tick);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a save the dialog outlived (closed and reopened meanwhile) stops before creating and leaves the new form alone', async () => {
    vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(ORBIT);
    const added = deferred<Project>();
    const add = vi.spyOn(api.projects, 'add').mockReturnValue(added.promise);
    const create = vi.spyOn(api.routines, 'create');
    const onClose = vi.fn();
    const view = render(<RoutineDialog open onClose={onClose} />);
    await act(tick);
    fillForm();
    await pickProject('Choose a folder…');
    fireEvent.click(saveButton());
    await act(tick);
    expect(add).toHaveBeenCalledWith(ORBIT);

    view.rerender(<RoutineDialog open={false} onClose={onClose} />);
    await act(tick);
    view.rerender(<RoutineDialog open onClose={onClose} />);
    await act(tick);
    fillForm('Weekly release notes');
    await act(async () => {
      added.resolve(orbit);
    });
    await act(tick);

    expect(create).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({
      level: 'warn', message: `Added ${orbit.name}, but the routine wasn't created`, detail: 'The dialog closed before it was saved.',
    });
    expect(projectPicker().textContent).toContain('Harbor');
    expect(hint()).toBeNull();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Weekly release notes');
    expect(saveButton().disabled).toBe(false);
  });

  it("a stale save that answers late neither closes the reopened dialog nor ends its own save", async () => {
    const first = deferred<RoutineView>();
    const second = deferred<RoutineView>();
    const create = vi.spyOn(api.routines, 'create').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const onClose = vi.fn();
    const view = render(<RoutineDialog open onClose={onClose} />);
    await act(tick);
    fillForm();
    fireEvent.click(saveButton());
    await act(tick);

    view.rerender(<RoutineDialog open={false} onClose={onClose} />);
    await act(tick);
    view.rerender(<RoutineDialog open onClose={onClose} />);
    await act(tick);
    fillForm('Weekly release notes');
    fireEvent.click(saveButton());
    await act(tick);
    expect(create).toHaveBeenCalledTimes(2);

    await act(async () => {
      first.resolve(routineView(create.mock.calls[0]![0]));
    });
    await act(tick);
    expect(onClose).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      second.resolve(routineView(create.mock.calls[1]![0]));
    });
    await act(tick);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Select › action rows', () => {
  beforeAll(stubDom);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const options = (onSelect: () => void) => [
    { value: 'apple', label: 'Apple' },
    { value: 'banana', label: 'Banana' },
    { value: 'choose', label: 'Choose a folder…', onSelect },
  ];

  it('typeahead on the closed trigger runs no action and leaves the value; plain options still typeahead', async () => {
    const onSelect = vi.fn();
    const onValueChange = vi.fn();
    render(<Select aria-label="Fruit" value="apple" onValueChange={onValueChange} options={options(onSelect)} />);
    const trigger = screen.getByRole('combobox', { name: 'Fruit' });
    trigger.focus();
    press('c', trigger);
    await act(tick);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onValueChange).not.toHaveBeenCalled();
    expect(trigger.textContent).toContain('Apple');
    cleanup();

    render(<Select aria-label="Fruit" value="apple" onValueChange={onValueChange} options={options(onSelect)} />);
    press('b', screen.getByRole('combobox', { name: 'Fruit' }));
    await act(tick);
    expect(onValueChange).toHaveBeenCalledWith('banana');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('chosen from the open list, an action runs and never becomes the value', async () => {
    const onSelect = vi.fn();
    const onValueChange = vi.fn();
    render(<Select aria-label="Fruit" value="apple" onValueChange={onValueChange} options={options(onSelect)} />);
    const trigger = screen.getByRole('combobox', { name: 'Fruit' });
    await act(async () => {
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
      fireEvent.click(trigger);
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('option', { name: 'Choose a folder…' }));
    });
    await act(tick);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onValueChange).not.toHaveBeenCalled();
    expect(trigger.textContent).toContain('Apple');
  });
});

describe('NewWorkspaceDialog › initialMode and onCreated', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/home';
    useNewProjectDraft.getState().setUrl(undefined);
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('without onCreated it still opens the new project', async () => {
    const cloned: Project = { id: 'proj-nimbus-web', name: 'nimbus-web', path: `${MOCK_HOME}/Projects/nimbus-web`, addedAt: 0 };
    vi.spyOn(api.projects, 'clone').mockResolvedValue(cloned);
    const onOpenChange = vi.fn();
    render(<NewWorkspaceDialog open onOpenChange={onOpenChange} initialMode="clone" />);
    await act(tick);
    fireEvent.change(screen.getByRole('textbox', { name: 'Git URL' }), { target: { value: 'https://git.example.com/acme/nimbus-web.git' } });
    fireEvent.click(screen.getByRole('button', { name: /Clone and add/ }));
    await act(tick);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(window.location.hash).toBe('#/w/proj-nimbus-web');
  });

  it('with onCreated it hands the project back (already in the store) and stays put', async () => {
    vi.spyOn(api.app, 'pickDirectory').mockResolvedValue(ORBIT);
    vi.spyOn(api.projects, 'add').mockResolvedValue(orbit);
    const onCreated = vi.fn();
    render(<NewWorkspaceDialog open onOpenChange={() => {}} onCreated={onCreated} />);
    await act(tick);
    fireEvent.click(screen.getByRole('button', { name: 'Choose…' }));
    await act(tick);
    fireEvent.click(screen.getByRole('button', { name: /Add project/ }));
    await act(tick);
    expect(onCreated).toHaveBeenCalledWith(orbit);
    expect(useProjectsStore.getState().projects.some((p) => p.id === orbit.id)).toBe(true);
    expect(window.location.hash).toBe('#/home');
  });

  it('lockMode hides the mode switch and describes that mode alone; locked to a folder, a pasted URL waits for the next New project', async () => {
    render(<NewWorkspaceDialog open onOpenChange={() => {}} initialMode="clone" lockMode />);
    await act(tick);
    expect(screen.getByRole('dialog', { name: 'New project', description: 'Clone a repository to this Mac.' })).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Git URL' }));
    cleanup();

    useNewProjectDraft.getState().setUrl('https://git.example.com/acme/harbor.git');
    render(<NewWorkspaceDialog open onOpenChange={() => {}} lockMode />);
    await act(tick);
    expect(screen.getByRole('dialog', { name: 'New project', description: "Add a folder that's already on this Mac." })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Git URL' })).toBeNull();
    expect(useNewProjectDraft.getState().url).toBe('https://git.example.com/acme/harbor.git');
    cleanup();

    // Unlocked, both modes and the full description, as before; the draft opens the clone tab and is consumed.
    render(<NewWorkspaceDialog open onOpenChange={() => {}} />);
    await act(tick);
    expect(screen.getByRole('dialog', { name: 'New project', description: "Add a folder that's already on this Mac, or clone a repository." })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Clone from Git URL' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByRole('textbox', { name: 'Git URL' }) as HTMLInputElement).value).toBe('https://git.example.com/acme/harbor.git');
    expect(useNewProjectDraft.getState().url).toBeUndefined();
  });

  it('passes onCloseAutoFocus through to the dialog: it runs when the dialog closes', async () => {
    const onCloseAutoFocus = vi.fn();
    const view = render(<NewWorkspaceDialog open onOpenChange={() => {}} onCloseAutoFocus={onCloseAutoFocus} />);
    await act(tick);
    expect(onCloseAutoFocus).not.toHaveBeenCalled();
    view.rerender(<NewWorkspaceDialog open={false} onOpenChange={() => {}} onCloseAutoFocus={onCloseAutoFocus} />);
    await act(tick);
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    expect(onCloseAutoFocus.mock.calls[0]![0]).toBeInstanceOf(Event);
  });
});
