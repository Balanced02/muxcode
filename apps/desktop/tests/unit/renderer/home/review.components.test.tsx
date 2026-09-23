// @vitest-environment jsdom
// Adversarial review of renderer-home components: destructive actions run once and never log out an imported profile, the New
// session / New project forms can't double-submit, non-folder drops and odd pastes are handled, Home stays cheap with 50 projects,
// sidebar keyboard navigation, loading/error states and stale data.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, Conversation, GitStatus, Project, SessionSummary } from '@shared/models';
import { AccountsView } from '../../../../src/renderer/src/components/accounts/AccountsView';
import { resetDismissedBanners } from '../../../../src/renderer/src/components/home/AvailabilityNotice';
import { HomeView } from '../../../../src/renderer/src/components/home/HomeView';
import { NewSessionPopover } from '../../../../src/renderer/src/components/home/NewSessionPopover';
import { NewWorkspaceDialog } from '../../../../src/renderer/src/components/home/NewWorkspaceDialog';
import { useNewProjectDraft } from '../../../../src/renderer/src/components/home/projectActions';
import { clearGitSummaryCache, GIT_SUMMARY_CONCURRENCY } from '../../../../src/renderer/src/components/home/useGitSummary';
import { WorkspaceView } from '../../../../src/renderer/src/components/home/WorkspaceView';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { removeSession, Sidebar } from '../../../../src/renderer/src/components/sidebar/Sidebar';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { seedStores, stubDom, tick } from './fixtures';

beforeAll(stubDom);
beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = '#/home';
  clearGitSummaryCache();
  resetDismissedBanners();
  useNewProjectDraft.getState().setUrl(undefined);
  seedStores();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const lastNotice = () => useAppStore.getState().notices.at(-1);
const flush = async (n = 3) => {
  for (let i = 0; i < n; i++) await act(tick);
};

// ---- Accounts -------------------------------------------------------------------------------------------------------------------

describe('Accounts: destructive actions', () => {
  const accountRow = (alias: string) =>
    document.querySelector<HTMLElement>(`[data-account-row="${useAccountsStore.getState().accounts.find((a) => a.alias === alias)!.id}"]`)!;

  async function openMenu(trigger: HTMLElement) {
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    await flush(1);
    return screen.findByRole('menu');
  }

  async function openLogoutDialog(alias: string) {
    const menu = await openMenu(within(accountRow(alias)).getByRole('button', { name: `Disconnect ${alias}` }));
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Log out and delete/ }));
    await flush(1);
    return screen.findByRole('dialog', { name: `Log out and delete ${alias}?` });
  }

  it('no menu anywhere on the page offers a logout for an imported account (row menu + … submenu)', async () => {
    render(<AccountsView />);
    for (const a of useAccountsStore.getState().accounts.filter((x) => !x.appOwned)) {
      const menu = await openMenu(within(accountRow(a.alias)).getByRole('button', { name: `More actions for ${a.alias}` }));
      const sub = within(menu).getByRole('menuitem', { name: /Disconnect/ });
      sub.focus();
      fireEvent.keyDown(sub, { key: 'ArrowRight' });
      await flush(1);
      const menus = screen.getAllByRole('menu');
      expect(menus.length).toBeGreaterThan(1);
      expect(document.body.textContent).toContain('Remove from MuxCode');
      expect(document.body.textContent).not.toContain('Log out and delete');
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await flush(1);
      cleanup();
      render(<AccountsView />);
    }
  });

  it('refuses removeAppOwned when the latest record is no longer app-created (defence in depth)', async () => {
    const removeAppOwned = vi.spyOn(api.accounts, 'removeAppOwned').mockResolvedValue();
    render(<AccountsView />);
    const dialog = await openLogoutDialog('claude-client');
    // accounts.changed lands while the dialog is open: the profile turns out not to be app-created.
    act(() => useAccountsStore.getState().applyAccounts(useAccountsStore.getState().accounts.map((a) => (a.alias === 'claude-client' ? { ...a, appOwned: false } : a))));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Type claude-client to confirm' }), { target: { value: 'claude-client' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Log out and delete' }));
    await flush();
    expect(removeAppOwned).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert').textContent).toContain("didn't create claude-client");
    expect(useAccountsStore.getState().accounts.some((a) => a.alias === 'claude-client')).toBe(true);
  });

  it('typed confirmation is exact: case, surrounding spaces and a prefix do not unlock it', async () => {
    render(<AccountsView />);
    const dialog = await openLogoutDialog('claude-client');
    const input = within(dialog).getByRole('textbox', { name: 'Type claude-client to confirm' });
    const button = within(dialog).getByRole('button', { name: 'Log out and delete' }) as HTMLButtonElement;
    for (const v of ['Claude-client', ' claude-client', 'claude-client ', 'claude', 'claude-client-2']) {
      fireEvent.change(input, { target: { value: v } });
      expect(button.disabled).toBe(true);
    }
    // Enter in the field with a wrong value doesn't run it either.
    const removeAppOwned = vi.spyOn(api.accounts, 'removeAppOwned');
    fireEvent.submit(input.closest('form')!);
    await flush();
    expect(removeAppOwned).not.toHaveBeenCalled();
  });

  it('a double click + Enter runs "Log out and delete" once', async () => {
    const pending = deferred<void>();
    const removeAppOwned = vi.spyOn(api.accounts, 'removeAppOwned').mockReturnValue(pending.promise);
    render(<AccountsView />);
    const dialog = await openLogoutDialog('claude-client');
    const input = within(dialog).getByRole('textbox', { name: 'Type claude-client to confirm' });
    fireEvent.change(input, { target: { value: 'claude-client' } });
    const button = within(dialog).getByRole('button', { name: 'Log out and delete' });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
      fireEvent.submit(input.closest('form')!);
    });
    await flush();
    expect(removeAppOwned).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve());
    await flush();
    expect(useAccountsStore.getState().accounts.some((a) => a.alias === 'claude-client')).toBe(false);
  });

  it('alias rename: Enter then blur while saving calls accounts.update once; a failure keeps the field', async () => {
    const pending = deferred<never>();
    const update = vi.spyOn(api.accounts, 'update').mockReturnValue(pending.promise);
    render(<AccountsView />);
    fireEvent.click(within(accountRow('claude-client')).getByRole('button', { name: 'Rename claude-client' }));
    const input = screen.getByRole('textbox', { name: 'New alias for claude-client' });
    fireEvent.change(input, { target: { value: 'claude-personal' } });
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.blur(input);
    });
    await flush(1);
    fireEvent.blur(input);
    expect(update).toHaveBeenCalledTimes(1);
    await act(async () => pending.reject(new Error('alias taken')));
    await flush();
    expect(screen.getByRole('textbox', { name: 'New alias for claude-client' })).toBeTruthy();
    expect(lastNotice()?.message).toBe("Couldn't update the account");
  });

  it('loading and error states', async () => {
    useAccountsStore.setState({ accounts: [], status: 'loading' });
    const { unmount } = render(<AccountsView />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    unmount();
    useAccountsStore.setState({ accounts: [], status: 'error', error: 'accounts.json is unreadable' });
    const load = vi.spyOn(useAccountsStore.getState(), 'load').mockResolvedValue();
    useAccountsStore.setState({ load });
    render(<AccountsView />);
    expect(screen.getByText("Couldn't load accounts")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(load).toHaveBeenCalled();
  });
});

// ---- New session ----------------------------------------------------------------------------------------------------------------

describe('NewSessionPopover: adversarial', () => {
  async function open(projectId = 'proj-harbor') {
    const onOpenChange = vi.fn();
    render(<NewSessionPopover projectId={projectId} open onOpenChange={onOpenChange} />);
    await flush(2);
    return { onOpenChange, popover: await screen.findByTestId('new-session-popover') };
  }

  it('⌘↵ twice and a click before the re-render create one session', async () => {
    const pending = deferred<Conversation>();
    const create = vi.spyOn(api.conversations, 'create').mockReturnValue(pending.promise);
    await open();
    const name = screen.getByLabelText('Session name');
    act(() => {
      fireEvent.keyDown(name, { key: 'Enter', metaKey: true });
      fireEvent.keyDown(name, { key: 'Enter', metaKey: true });
      fireEvent.submit(name.closest('form')!);
    });
    await flush();
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve({ id: 'conv-new', projectId: 'proj-harbor' } as Conversation));
    await flush();
    expect(window.location.hash).toBe('#/s/conv-new');
  });

  it('a folder that is not a repository (git.branches answers { local: [] }) cannot get a worktree but can still start a session', async () => {
    vi.spyOn(api.git, 'branches').mockResolvedValue({ local: [] });
    const create = vi.spyOn(api.conversations, 'create').mockResolvedValue({ id: 'conv-new', projectId: 'proj-harbor' } as Conversation);
    await open();
    const checkbox = screen.getByRole('checkbox') as HTMLButtonElement;
    expect(checkbox.disabled).toBe(true);
    expect(screen.getByText('· not a git repository')).toBeTruthy();
    fireEvent.click(checkbox);
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: /Create session/ }));
    await flush();
    expect(create).toHaveBeenCalledWith('proj-harbor', expect.objectContaining({ worktree: undefined }));
  });

  it('a repository without commits explains why no worktree; a failing branches call behaves like a non-repo', async () => {
    vi.spyOn(api.git, 'branches').mockResolvedValue({ local: [], current: 'main' });
    await open();
    expect(screen.getByText('· no commits yet')).toBeTruthy();
    cleanup();
    vi.spyOn(api.git, 'branches').mockRejectedValue(new Error('git missing'));
    await open();
    expect((screen.getByRole('checkbox') as HTMLButtonElement).disabled).toBe(true);
  });

  it('a new branch that clashes with an existing ref is refused', async () => {
    vi.spyOn(api.git, 'branches').mockResolvedValue({ local: ['main', 'session/calendar'], current: 'main' });
    await open();
    fireEvent.click(screen.getByRole('checkbox'));
    const branch = screen.getByRole('textbox', { name: 'Worktree branch' });
    fireEvent.change(branch, { target: { value: 'session' } });
    expect(screen.getByRole('alert').textContent).toContain('session/calendar');
    fireEvent.change(branch, { target: { value: 'Main' } });
    expect(screen.getByRole('alert').textContent).toContain('already exists');
    expect((screen.getByRole('button', { name: /Create session/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('explains when no account may start a session in this project', async () => {
    const projects = useProjectsStore.getState().projects.map((p) => (p.id === 'proj-harbor' ? { ...p, allowedAccountIds: ['acc-claude-ops'] } : p));
    useProjectsStore.setState({ projects });
    await open();
    expect(screen.getByRole('status').textContent).toContain('No connected account can start sessions in this project');
    expect((screen.getByRole('button', { name: /Create session/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// ---- New project --------------------------------------------------------------------------------------------------------------

describe('NewWorkspaceDialog: adversarial', () => {
  it('appInfo arriving after opening keeps a pasted URL', async () => {
    useNewProjectDraft.getState().setUrl('git@git.example.com:acme/harbor.git');
    useAppStore.setState({ appInfo: undefined, settings: { ...useAppStore.getState().settings!, reposRoots: [] } });
    render(<NewWorkspaceDialog open onOpenChange={() => {}} />);
    await flush(1);
    const url = () => screen.getByRole('textbox', { name: 'Git URL' }) as HTMLInputElement;
    expect(url().value).toBe('git@git.example.com:acme/harbor.git');
    const seeded = seedStores();   // appInfo (home) and settings load now
    void seeded;
    await flush();
    expect(url().value).toBe('git@git.example.com:acme/harbor.git');
    expect(screen.getByText('~/Projects/harbor')).toBeTruthy();   // the empty "Clone into" picked up the projects folder
  });

  it('accepts a self-hosted URL without .git, refuses option-looking input, and clones once', async () => {
    const pending = deferred<Project>();
    const clone = vi.spyOn(api.projects, 'clone').mockReturnValue(pending.promise);
    useNewProjectDraft.getState().setUrl('https://git.example.com/acme/harbor');
    render(<NewWorkspaceDialog open onOpenChange={() => {}} />);
    await flush(1);
    const url = screen.getByRole('textbox', { name: 'Git URL' });
    const button = () => screen.getByRole('button', { name: /Clone and add|Cloning/ }) as HTMLButtonElement;
    expect(button().disabled).toBe(false);
    fireEvent.change(url, { target: { value: '--upload-pack=touch' } });
    expect(button().disabled).toBe(true);
    fireEvent.change(url, { target: { value: 'https://git.example.com/acme/harbor' } });
    act(() => {
      fireEvent.click(button());
      fireEvent.submit(url.closest('form')!);
    });
    await flush();
    expect(clone).toHaveBeenCalledTimes(1);
    expect(clone).toHaveBeenCalledWith('https://git.example.com/acme/harbor', '/Users/alex/Projects');
    await act(async () => pending.reject(new Error('/Users/alex/Projects/harbor already exists')));
    await flush();
    expect(screen.getByRole('alert').textContent).toContain('already exists');
  });
});

// ---- Home: drops, pastes, scale, banners ---------------------------------------------------------------------------------------

describe('Home: drops and pastes', () => {
  const drop = (target: HTMLElement, dataTransfer: object) => {
    fireEvent.dragEnter(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
  };

  it('a dropped file (not a folder) shows a notice and navigates nowhere', async () => {
    const add = vi.spyOn(api.projects, 'add').mockRejectedValue(new Error("Error invoking remote method 'projects:add': Error: Not a folder"));
    vi.spyOn(api, 'pathForFile').mockReturnValue('/Users/alex/Projects/harbor/README.md');
    render(<HomeView />);
    drop(screen.getByTestId('home-drop-zone'), { types: ['Files'], files: [new File(['x'], 'README.md')] });
    await flush();
    expect(add).toHaveBeenCalledWith('/Users/alex/Projects/harbor/README.md');
    expect(lastNotice()).toMatchObject({ level: 'error', message: "Couldn't add the project", detail: 'Not a folder' });
    expect(window.location.hash).toBe('#/home');
    expect(screen.getByTestId('home-drop-zone').textContent).toContain('Drop a folder here to add a project');
  });

  it('a folder and a file dropped together: the folder is added and opened', async () => {
    const folder: Project = { id: 'proj-new', name: 'tempo-web', path: '/Users/alex/Projects/tempo-web', addedAt: 1 };
    vi.spyOn(api.projects, 'add').mockImplementation(async (p) => {
      if (p.endsWith('.png')) throw new Error('Not a folder');
      return folder;
    });
    const paths = ['/Users/alex/Projects/tempo-web', '/Users/alex/Desktop/shot.png'];
    vi.spyOn(api, 'pathForFile').mockImplementation(() => paths.shift() ?? '');
    render(<HomeView />);
    drop(screen.getByTestId('home-drop-zone'), { types: ['Files'], files: [new File([''], 'tempo-web'), new File([''], 'shot.png')] });
    await flush();
    expect(window.location.hash).toBe('#/w/proj-new');
    expect(lastNotice()?.detail).toBe('Not a folder');
  });

  it('a drop without a readable path (e.g. from a browser) explains itself; text drags are ignored', async () => {
    const add = vi.spyOn(api.projects, 'add');
    vi.spyOn(api, 'pathForFile').mockReturnValue('');
    render(<HomeView />);
    const zone = screen.getByTestId('home-drop-zone');
    drop(zone, { types: ['Files'], files: [new File([''], 'harbor')] });
    await flush();
    expect(add).not.toHaveBeenCalled();
    expect(lastNotice()?.message).toBe("Couldn't read the dropped folder");

    const before = useAppStore.getState().notices.length;
    const textDrop = { types: ['text/plain'], files: [], getData: () => 'https://github.com/acme/harbor.git' };
    fireEvent.dragEnter(zone, { dataTransfer: textDrop });
    expect(zone.textContent).not.toContain('Drop to add the project');
    const notPrevented = fireEvent.drop(zone, { dataTransfer: textDrop });
    await flush();
    expect(notPrevented).toBe(true);
    expect(add).not.toHaveBeenCalled();
    expect(useAppStore.getState().notices.length).toBe(before);
  });

  it('paste is ignored inside a text field and while an overlay is open', () => {
    render(
      <>
        <HomeView />
        <input aria-label="Other field" />
      </>,
    );
    const paste = (target: EventTarget) => {
      const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(e, 'clipboardData', { value: { getData: () => 'git@git.example.com:acme/harbor.git' } });
      target.dispatchEvent(e);
    };
    paste(screen.getByRole('textbox', { name: 'Other field' }));
    expect(useUiStore.getState().newWorkspaceOpen).toBe(false);
    act(() => useUiStore.getState().setPaletteOpen(true));
    paste(document.body);
    expect(useUiStore.getState().newWorkspaceOpen).toBe(false);
    act(() => useUiStore.getState().setPaletteOpen(false));
    paste(document.body);
    expect(useUiStore.getState().newWorkspaceOpen).toBe(true);
  });
});

describe('Home: scale and states', () => {
  const statusOf = (): GitStatus => ({ isRepo: true, branch: 'main', ahead: 0, behind: 0, files: [], additions: 0, deletions: 0 });

  function manyProjects(n: number): Project[] {
    return Array.from({ length: n }, (_, i) => ({ id: `proj-${i}`, name: `Nimbus API ${i}`, path: `/Users/alex/Projects/nimbus-${i}`, addedAt: i }));
  }

  it('50 projects: git.status runs only for the five rows on screen, at most four at a time', async () => {
    const calls: { path: string; done: () => void }[] = [];
    let active = 0;
    let maxActive = 0;
    vi.spyOn(api.git, 'status').mockImplementation((path) => {
      active++;
      maxActive = Math.max(maxActive, active);
      return new Promise((resolve) => {
        calls.push({ path, done: () => {
          active--;
          resolve(statusOf());
        } });
      });
    });
    useProjectsStore.setState({ projects: manyProjects(50), summaries: [] });
    render(<HomeView />);
    await flush();
    expect(calls).toHaveLength(GIT_SUMMARY_CONCURRENCY);
    while (calls.some((c) => c.done)) {
      const next = calls.find((c) => c.done)!;
      const done = next.done;
      (next as { done?: () => void }).done = undefined;
      await act(async () => done());
      await flush(1);
    }
    expect(calls).toHaveLength(5);
    expect(maxActive).toBeLessThanOrEqual(GIT_SUMMARY_CONCURRENCY);
    expect(within(screen.getByRole('region', { name: 'Continue where you left off' })).getAllByRole('listitem')).toHaveLength(5);

    fireEvent.click(screen.getByRole('button', { name: 'View all 50' }));
    await flush();
    expect(maxActive).toBeLessThanOrEqual(GIT_SUMMARY_CONCURRENCY);
    expect(within(screen.getByRole('region', { name: 'Continue where you left off' })).getAllByRole('listitem')).toHaveLength(50);
  });

  it('a dismissed limit banner comes back for a new limit', async () => {
    render(<HomeView />);
    await flush(1);
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    const work = useUsageStore.getState().states['acc-claude-work']!;
    const later = (work.block!.resetsAt ?? Date.now()) + 3_600_000;
    act(() => useUsageStore.setState({ states: { ...useUsageStore.getState().states, 'acc-claude-work': { ...work, block: { ...work.block!, resetsAt: later } } } }));
    await flush(1);
    expect(screen.getByRole('alert').textContent).toContain("claude-work isn't currently available");
  });

  it('projects error with nothing loaded shows Retry; the project overview shows the load error instead of "not found"', async () => {
    const load = vi.fn().mockResolvedValue(undefined);
    useProjectsStore.setState({ projects: [], summaries: [], status: { ...useProjectsStore.getState().status, projects: 'error' }, errors: { projects: 'projects.json is unreadable' }, load });
    render(<HomeView />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(load).toHaveBeenCalledTimes(1);
    cleanup();
    render(<WorkspaceView projectId="proj-harbor" />);
    expect(screen.getByText("Couldn't load projects")).toBeTruthy();
    expect(screen.queryByText('Project not found')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('allowed accounts: ids of removed accounts do not count towards "keep at least one"', async () => {
    const update = vi.spyOn(api.projects, 'update').mockImplementation(async (id, patch) => ({ ...useProjectsStore.getState().projects.find((p) => p.id === id)!, ...patch }));
    useProjectsStore.setState({
      projects: useProjectsStore.getState().projects.map((p) => (p.id === 'proj-harbor' ? { ...p, allowedAccountIds: ['acc-removed', 'acc-claude'] } : p)),
    });
    render(<WorkspaceView projectId="proj-harbor" />);
    await flush(1);
    update.mockClear();
    const group = screen.getByRole('group', { name: 'Allowed accounts' });
    const claude = within(group).getAllByRole('checkbox').find((c) => c.getAttribute('aria-checked') === 'true')!;
    fireEvent.click(claude);
    await flush(1);
    expect(update).not.toHaveBeenCalled();
    expect(lastNotice()?.message).toBe('Keep at least one account allowed');
  });
});

// ---- Sidebar ------------------------------------------------------------------------------------------------------------------

describe('Sidebar: keyboard, scale, states', () => {
  const header = (name: string) => within(screen.getByRole('region', { name })).getByRole('button', { name, expanded: true });

  it('arrow keys move between headers, rows and "Add project…"; ← / → collapse, expand and leave a group', () => {
    render(<Sidebar />);
    const harbor = header('Harbor');
    harbor.focus();
    fireEvent.keyDown(harbor, { key: 'ArrowDown' });
    const first = document.activeElement as HTMLElement;
    expect(first.getAttribute('data-sidebar-item')).toBe('session');
    expect(first.closest('[data-project-group]')?.getAttribute('data-project-group')).toBe('proj-harbor');

    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect((document.activeElement as HTMLElement).getAttribute('data-sidebar-item')).toBe('session');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(harbor);

    fireEvent.keyDown(harbor, { key: 'ArrowLeft' });
    expect(harbor.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(harbor, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Tempo');   // Harbor's rows are hidden

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(harbor);
    fireEvent.keyDown(harbor, { key: 'ArrowRight' });
    expect(harbor.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(harbor, { key: 'ArrowRight' });
    expect((document.activeElement as HTMLElement).getAttribute('data-sidebar-item')).toBe('session');

    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement?.textContent).toContain('Add project…');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(harbor);
    fireEvent.keyDown(harbor, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search sessions' }));
  });

  it('arrow keys inside the rename field edit text instead of moving focus', () => {
    render(<Sidebar />);
    fireEvent.keyDown(document.querySelector('[data-session-row="conv-routine-editor"]')!, { key: 'F2' });
    const input = screen.getByRole('textbox', { name: 'Session title' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(input);
  });

  it('50 projects with a 200-session group render 8 rows per group and stay usable', () => {
    const first = useProjectsStore.getState().summaries[0]!;
    const base: SessionSummary = { ...first, branch: undefined, conversation: { ...first.conversation, worktree: undefined } };
    const projects: Project[] = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, name: `Lumen Studio ${i}`, path: `/Users/alex/Projects/lumen-${i}`, addedAt: i }));
    const summaries: SessionSummary[] = [];
    for (let i = 0; i < 200; i++) summaries.push({ ...base, live: undefined, status: 'idle', conversation: { ...base.conversation, worktree: undefined, id: `big-${i}`, projectId: 'p0', title: `Session ${i}`, updatedAt: 10_000 - i } });
    for (let p = 1; p < 50; p++) summaries.push({ ...base, live: undefined, status: 'idle', conversation: { ...base.conversation, id: `small-${p}`, projectId: `p${p}`, title: `Routine ${p}`, updatedAt: p } });
    useProjectsStore.setState({ projects, summaries });
    const t0 = performance.now();
    render(<Sidebar />);
    const elapsed = performance.now() - t0;
    expect(document.querySelectorAll('[data-session-row]')).toHaveLength(8 + 49);
    expect(within(screen.getByRole('region', { name: 'Lumen Studio 0' })).getByRole('button', { name: 'Show 192 more' })).toBeTruthy();
    expect(elapsed).toBeLessThan(3000);

    fireEvent.change(screen.getByRole('textbox', { name: 'Search sessions' }), { target: { value: 'session 19' } });
    // "Session 19", "Session 119" and "Session 190"…"Session 199" all show while searching (no "Show more" slice).
    expect(document.querySelectorAll('[data-session-row]')).toHaveLength(12);
  });

  it('long titles and project names truncate instead of widening the sidebar', () => {
    const long = 'Carer home layout pass with a very long description that keeps going well past the sidebar width'.repeat(3);
    const s = useProjectsStore.getState();
    useProjectsStore.setState({
      summaries: s.summaries.map((x) => (x.conversation.id === 'conv-routine-editor' ? { ...x, conversation: { ...x.conversation, title: long } } : x)),
      projects: s.projects.map((p) => (p.id === 'proj-harbor' ? { ...p, name: `Harbor ${'x'.repeat(200)}` } : p)),
    });
    render(<Sidebar />);
    const title = document.querySelector('[data-session-row="conv-routine-editor"] [data-session-title]')!;
    expect(title.className).toMatch(/\btruncate\b/);
    expect(title.className).toMatch(/\bmin-w-0\b/);
    expect(title.getAttribute('title')).toBe(long);
    const name = document.querySelector('[data-project-group="proj-harbor"] [data-sidebar-item="group"] span.truncate');
    expect(name?.textContent).toContain('Harbor xxx');
  });

  it('loading skeleton, then an error with Retry', () => {
    useProjectsStore.setState({ projects: [], summaries: [], status: { ...useProjectsStore.getState().status, projects: 'loading' } });
    const { unmount } = render(<Sidebar />);
    expect(screen.getByLabelText('Loading sessions').getAttribute('aria-busy')).toBe('true');
    unmount();
    const load = vi.fn().mockResolvedValue(undefined);
    useProjectsStore.setState({ status: { ...useProjectsStore.getState().status, projects: 'error' }, errors: { projects: 'projects.json is unreadable' }, load });
    render(<Sidebar />);
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load projects");
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: /Retry/ }));
    expect(load).toHaveBeenCalled();
  });

  it('opening a group filter on a collapsed group expands it and focuses the field', async () => {
    render(<Sidebar />);
    fireEvent.click(header('Tempo'));
    expect(document.querySelector('[data-session-row="conv-repeat-rules"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Filter Tempo sessions' }));
    await flush(1);
    const field = screen.getByRole('textbox', { name: 'Filter Tempo sessions' });
    expect(document.activeElement).toBe(field);
    expect(document.querySelector('[data-session-row="conv-repeat-rules"]')).not.toBeNull();
  });

  it('a non-folder drop on the sidebar shows a notice; a text drag is ignored', async () => {
    vi.spyOn(api.projects, 'add').mockRejectedValue(new Error('Not a folder'));
    vi.spyOn(api, 'pathForFile').mockReturnValue('/Users/alex/Desktop/notes.txt');
    render(<Sidebar />);
    const sidebar = screen.getByTestId('sidebar');
    fireEvent.dragEnter(sidebar, { dataTransfer: { types: ['text/plain'], files: [] } });
    expect(sidebar.textContent).not.toContain('Drop a folder to add a project');
    fireEvent.dragEnter(sidebar, { dataTransfer: { types: ['Files'], files: [] } });
    expect(sidebar.textContent).toContain('Drop a folder to add a project');
    fireEvent.drop(sidebar, { dataTransfer: { types: ['Files'], files: [new File([''], 'notes.txt')] } });
    await flush();
    expect(sidebar.textContent).not.toContain('Drop a folder to add a project');
    expect(lastNotice()).toMatchObject({ message: "Couldn't add the project", detail: 'Not a folder' });
  });

  it('rename keeps fields that changed while editing (optimistic update uses the latest record)', async () => {
    vi.spyOn(api.conversations, 'rename').mockRejectedValue(new Error('offline'));
    render(<Sidebar />);
    fireEvent.doubleClick(document.querySelector('[data-session-row="conv-routine-editor"]')!);
    const input = screen.getByRole('textbox', { name: 'Session title' });
    act(() => {
      const c = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-routine-editor')!.conversation;
      useProjectsStore.getState().applyConversation({ ...c, updatedAt: 123_456, model: 'opus' });
    });
    fireEvent.change(input, { target: { value: 'Routine editor polish' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await flush();
    const c = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-routine-editor')!.conversation;
    expect(c).toMatchObject({ title: 'Routine editor work', updatedAt: 123_456, model: 'opus' });
  });

  it('"Delete session and transcripts…" calls conversations.remove with what the confirmation showed (never archive) and drops the row', async () => {
    const conversation = useProjectsStore.getState().summaries.find((x) => x.conversation.id === 'conv-routine-editor')!.conversation;
    const remove = vi.spyOn(api.conversations, 'remove');
    const archive = vi.spyOn(api.conversations, 'archive');
    await removeSession(conversation, { transcripts: true });
    expect(remove).toHaveBeenCalledWith('conv-routine-editor', { transcripts: true });
    expect(archive).not.toHaveBeenCalled();
    expect(useProjectsStore.getState().summaries.some((x) => x.conversation.id === 'conv-routine-editor')).toBe(false);
    expect((await api.projects.summaries()).some((x) => x.conversation.id === 'conv-routine-editor')).toBe(false);
  });
});

// ---- Settings -----------------------------------------------------------------------------------------------------------------

describe('Settings: custom binary path', () => {
  it('Enter saves once (through blur); a relative path is refused', async () => {
    const updateSettings = vi.spyOn(api.app, 'updateSettings').mockImplementation(async (patch) => ({ ...(useAppStore.getState().settings as AppSettings), ...patch }));
    vi.spyOn(api.app, 'getInfo').mockResolvedValue(useAppStore.getState().appInfo!);
    useAppStore.setState({ settings: { ...useAppStore.getState().settings!, claudeBinary: 'custom', customBinaryPath: undefined } });
    render(<SettingsView />);
    const input = screen.getByRole('textbox', { name: 'Custom claude path' });
    input.focus();
    fireEvent.change(input, { target: { value: 'bin/claude' } });
    fireEvent.blur(input);
    expect(screen.getByRole('alert').textContent).toContain('absolute path');
    expect(updateSettings).not.toHaveBeenCalled();

    input.focus();
    fireEvent.change(input, { target: { value: '/opt/homebrew/bin/claude' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);   // jsdom doesn't fire blur for element.blur() on an unfocused document; make sure a real blur can't save twice
    await flush();
    expect(updateSettings.mock.calls.filter(([p]) => p.customBinaryPath === '/opt/homebrew/bin/claude').length).toBeLessThanOrEqual(1);
    expect(updateSettings).toHaveBeenCalledWith({ customBinaryPath: '/opt/homebrew/bin/claude', claudeBinary: 'custom' });
  });
});
