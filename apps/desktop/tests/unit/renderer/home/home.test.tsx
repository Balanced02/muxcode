// @vitest-environment jsdom
// Home (DESIGN §6.4) and the project overview: greeting + subline, default-account banners, projects list, paste a Git URL → New
// project pre-filled, folder drop → projects.add, New project dialog (add folder / clone), project default account.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '@shared/models';
import { HomeView } from '../../../../src/renderer/src/components/home/HomeView';
import { NewWorkspaceDialog } from '../../../../src/renderer/src/components/home/NewWorkspaceDialog';
import { WorkspaceView } from '../../../../src/renderer/src/components/home/WorkspaceView';
import { countPhrase, greetingFor, homeSubline, latestOwnSession, projectActivities, relativeLong } from '../../../../src/renderer/src/components/home/homeModel';
import { useNewProjectDraft } from '../../../../src/renderer/src/components/home/projectActions';
import { clearGitSummaryCache } from '../../../../src/renderer/src/components/home/useGitSummary';
import { api } from '../../../../src/renderer/src/lib/api';
import { createMockContext } from '../../../../src/renderer/src/mock/context';
import { MOCK_ROUTINE_CONVERSATION_ID } from '../../../../src/renderer/src/mock/data';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { seedStores, stubDom, tick } from './fixtures';

describe('homeModel', () => {
  it('greets by first name by time of day, else "Welcome back"', () => {
    const at = (h: number) => new Date(2026, 8, 16, h, 5).getTime();
    expect(greetingFor('Alex Example', at(9))).toBe('Good morning, Alex');
    expect(greetingFor('Alex Example', at(14))).toBe('Good afternoon, Alex');
    expect(greetingFor('Alex', at(21))).toBe('Good evening, Alex');
    expect(greetingFor(undefined, at(9))).toBe('Welcome back');
    expect(greetingFor('   ', at(9))).toBe('Welcome back');
  });

  it('writes the subline like the design', () => {
    const now = Date.now();
    const latest = { conversation: { updatedAt: now - 18 * 60_000 } } as Parameters<typeof homeSubline>[1];
    expect(homeSubline(3, latest, 'claude-work', now)).toBe('Three projects open. Last session 18 minutes ago as claude-work.');
    expect(homeSubline(1, undefined, undefined, now)).toBe('One project open. No sessions yet.');
    expect(homeSubline(0, undefined, undefined, now)).toBe('No projects yet.');
    expect(countPhrase(14, 'project')).toBe('14 projects');
    expect(relativeLong(now - 60_000, now)).toBe('1 minute ago');
    expect(relativeLong(now - 26 * 3_600_000, now)).toBe('yesterday');
  });

  it("the subline's last session is the newest one the owner works in: not archived, not a routine's run", () => {
    const summary = (id: string, updatedAt: number, extra: { archived?: boolean; routineId?: string } = {}) =>
      ({ conversation: { id, updatedAt, ...extra } }) as Parameters<typeof homeSubline>[1] & object;
    const own = summary('own', 100);
    const older = summary('older', 50);
    expect(latestOwnSession([older, own, summary('run', 300, { routineId: 'routine-1' }), summary('gone', 400, { archived: true })])).toBe(own);
    expect(latestOwnSession([summary('run', 300, { routineId: 'routine-1' })])).toBeUndefined();
    expect(latestOwnSession([])).toBeUndefined();
  });

  it("project activity leaves out a routine's runs: not in its sessions, counts or last activity", () => {
    const ctx = createMockContext();
    const summaries = ctx.summaries();
    const harbor = projectActivities(ctx.data.projects, summaries).find((a) => a.project.id === 'proj-harbor')!;
    expect(harbor.sessions.map((s) => s.conversation.id)).not.toContain(MOCK_ROUTINE_CONVERSATION_ID);
    expect(harbor.sessions).toHaveLength(4);

    // A routine running right now, newer than anything else: Nimbus stays last and its counts stay 0.
    const now = Date.now();
    const nimbusRun = structuredClone(summaries.find((s) => s.conversation.projectId === 'proj-nimbus')!);
    nimbusRun.conversation = { ...nimbusRun.conversation, id: 'conv-nimbus-run', routineId: 'routine-hourly', updatedAt: now + 60_000 };
    nimbusRun.status = 'running';
    const activities = projectActivities(ctx.data.projects, [...summaries, nimbusRun]);
    const nimbus = activities.find((a) => a.project.id === 'proj-nimbus')!;
    expect(nimbus.sessions.map((s) => s.conversation.id)).toEqual(['conv-household-split']);
    expect(nimbus.running).toBe(0);
    expect(nimbus.lastActivity).toBeLessThan(now);
    expect(activities.at(-1)?.project.id).toBe('proj-nimbus');
  });
});

describe('HomeView', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/home';
    clearGitSummaryCache();
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the greeting, projects, the limited default banner and the right column', async () => {
    render(<HomeView />);
    await act(tick);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Good (morning|afternoon|evening), Alex$/);
    expect(screen.getByText(/^Four projects open\. Last session .* as claude\.$/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /New project/ })).toBeTruthy();
    const banner = screen.getByRole('alert');
    expect(banner.textContent).toContain("claude-work isn't currently available for new requests");
    const projects = within(screen.getByRole('region', { name: 'Continue where you left off' })).getAllByRole('listitem');
    expect(projects).toHaveLength(4);
    expect(screen.getByTestId('home-rail').textContent).toContain('Connect another account');
    expect(screen.getByTestId('home-rail').textContent).toContain('Switched Harbor to claude-work');

    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the Reconnect card when a default account is disconnected', () => {
    seedStores('disconnected');
    render(<HomeView />);
    const card = screen.getByRole('alert');
    expect(card.textContent).toContain('claude-work needs to be connected again before it can run new sessions.');
    fireEvent.click(within(card).getByRole('button', { name: 'Reconnect' }));
    expect(useUiStore.getState().signIn).toEqual({ reloginAccountId: 'acc-claude-work' });
  });

  it("a lost sign-in says which on the Reconnect card and in the rail's account list (§5.6)", () => {
    seedStores('disconnected');
    useAccountsStore.setState({
      accounts: useAccountsStore.getState().accounts.map((a) => (a.alias === 'claude-work' ? { ...a, signInLost: { reason: 'expired' as const, at: Date.now() } } : a)),
    });
    render(<HomeView />);
    const card = screen.getByRole('alert');
    expect(card.textContent).toContain('claude-work needs to be connected again before it can run new sessions.');
    expect(within(card).getByText('Sign-in expired')).toBeTruthy();
    expect(within(card).queryByText('Disconnected')).toBeNull();
    const rows = within(screen.getByTestId('account-list')).getAllByTestId('account-row');
    const work = rows.find((r) => r.textContent?.includes('claude-work'))!;
    expect(work.textContent).toMatch(/Sign-in expired · \d+ projects?$/);
    expect(work.getAttribute('aria-label')).toMatch(/Sign-in expired · \d+ projects?$/);
    expect(rows.filter((r) => r !== work).some((r) => r.textContent?.includes('Sign-in'))).toBe(false);
    fireEvent.click(within(card).getByRole('button', { name: 'Reconnect' }));
    expect(useUiStore.getState().signIn).toEqual({ reloginAccountId: 'acc-claude-work' });
  });

  it('empty state: no projects offers a secondary Add project… (New project stays the one primary); one account offers Add account', () => {
    seedStores('empty');
    render(<HomeView />);
    expect(screen.getAllByText('Add a project folder to start working with Claude.')).toHaveLength(1);
    expect(screen.getByText('No projects yet.')).toBeTruthy();
    const add = screen.getByRole('button', { name: 'Add project…' });
    expect(add.className).not.toContain('bg-primary');
    expect(screen.queryByRole('button', { name: 'Open repository' })).toBeNull();
    expect(screen.queryByText(/Open a repository/)).toBeNull();
    // One primary button for adding a project (the account card's Add account is a different action).
    const primaries = screen.getAllByRole('button').filter((b) => /(^|\s)bg-primary(\s|$)/.test(b.className) && /project|repositor/i.test(b.textContent ?? ''));
    expect(primaries.map((b) => b.textContent)).toEqual([expect.stringContaining('New project')]);
    expect(screen.getByRole('button', { name: 'Add account' })).toBeTruthy();
  });

  it('pasting a Git URL opens New project pre-filled; other text is ignored', () => {
    render(<HomeView />);
    const paste = (text: string, target: EventTarget = document.body) => {
      const e = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(e, 'clipboardData', { value: { getData: () => text } });
      target.dispatchEvent(e);
    };
    paste('just some words');
    expect(useUiStore.getState().newWorkspaceOpen).toBe(false);
    paste('git@git.example.com:acme/harbor.git');
    expect(useUiStore.getState().newWorkspaceOpen).toBe(true);
    expect(useNewProjectDraft.getState().url).toBe('git@git.example.com:acme/harbor.git');
  });

  it('dropping a folder on the drop zone adds it as a project and opens it', async () => {
    const added: Project = { id: 'proj-new', name: 'tempo-web', path: '/Users/alex/Projects/tempo-web', addedAt: 1 };
    const add = vi.spyOn(api.projects, 'add').mockResolvedValue(added);
    vi.spyOn(api, 'pathForFile').mockReturnValue('/Users/alex/Projects/tempo-web');
    render(<HomeView />);
    const zone = screen.getByTestId('home-drop-zone');
    const file = new File([''], 'tempo-web');
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none' };
    fireEvent.dragEnter(zone, { dataTransfer });
    expect(zone.textContent).toContain('Drop to add the project');
    fireEvent.drop(zone, { dataTransfer });
    await act(tick);
    expect(add).toHaveBeenCalledWith('/Users/alex/Projects/tempo-web');
    expect(useProjectsStore.getState().projects.some((p) => p.id === 'proj-new')).toBe(true);
    expect(window.location.hash).toBe('#/w/proj-new');
  });
});

describe('NewWorkspaceDialog', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/home';
    useNewProjectDraft.getState().setUrl(undefined);
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useNewProjectDraft.getState().setUrl(undefined);
  });

  it('adds a chosen folder', async () => {
    vi.spyOn(api.app, 'pickDirectory').mockResolvedValue('/Users/alex/Projects/lumen');
    const add = vi.spyOn(api.projects, 'add').mockResolvedValue({ id: 'proj-lumen', name: 'Lumen Studio', path: '/Users/alex/Projects/lumen', addedAt: 0 });
    const onOpenChange = vi.fn();
    render(<NewWorkspaceDialog open onOpenChange={onOpenChange} />);
    const addButton = screen.getByRole('button', { name: /Add project/ }) as HTMLButtonElement;
    expect(addButton.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Choose…' }));
    await act(tick);
    expect(screen.getByTestId('new-project-folder').textContent).toBe('~/Projects/lumen');
    fireEvent.click(addButton);
    await act(tick);
    expect(add).toHaveBeenCalledWith('/Users/alex/Projects/lumen');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(window.location.hash).toBe('#/w/proj-lumen');
  });

  it('opens on the clone tab with a pasted URL and clones into the projects folder', async () => {
    const clone = vi.spyOn(api.projects, 'clone').mockResolvedValue({ id: 'proj-x', name: 'harbor', path: '/Users/alex/Projects/harbor', addedAt: 0 });
    useNewProjectDraft.getState().setUrl('git@git.example.com:acme/harbor.git');
    render(<NewWorkspaceDialog open onOpenChange={() => {}} />);
    await act(tick);
    const url = screen.getByRole('textbox', { name: 'Git URL' }) as HTMLInputElement;
    expect(url.value).toBe('git@git.example.com:acme/harbor.git');
    expect(screen.getByText('~/Projects/harbor')).toBeTruthy();
    fireEvent.change(url, { target: { value: 'not a url' } });
    expect((screen.getByRole('button', { name: /Clone and add/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(url, { target: { value: 'https://github.com/acme/nimbus-api.git' } });
    fireEvent.click(screen.getByRole('button', { name: /Clone and add/ }));
    await act(tick);
    expect(clone).toHaveBeenCalledWith('https://github.com/acme/nimbus-api.git', '/Users/alex/Projects');
  });
});

describe('WorkspaceView', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/w/proj-harbor';
    clearGitSummaryCache();
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lists the project sessions and git summary; unknown projects get a not-found state', async () => {
    render(<WorkspaceView projectId="proj-harbor" />);
    await act(tick);
    await act(tick);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Harbor');
    expect(screen.getByText('9 uncommitted')).toBeTruthy();
    const sessions = within(screen.getByRole('region', { name: 'Sessions' }));
    expect(sessions.getAllByRole('listitem')).toHaveLength(4);
    // The sample routine's run in Harbor is listed on the Routines page's Runs tab, not here.
    expect(sessions.queryByText(/^Morning PR summary · /)).toBeNull();
    cleanup();
    render(<WorkspaceView projectId="proj-gone" />);
    expect(screen.getByText('Project not found')).toBeTruthy();
  });

  it('restricting accounts keeps at least one allowed', async () => {
    const update = vi.spyOn(api.projects, 'update').mockImplementation(async (id, patch) => ({ ...useProjectsStore.getState().projects.find((p) => p.id === id)!, ...patch }));
    render(<WorkspaceView projectId="proj-harbor" />);
    await act(tick);
    fireEvent.click(screen.getByRole('switch'));
    await act(tick);
    const ids = useAccountsStore.getState().accounts.map((a) => a.id);
    expect(update).toHaveBeenLastCalledWith('proj-harbor', { allowedAccountIds: ids });
    const group = screen.getByRole('group', { name: 'Allowed accounts' });
    expect(within(group).getAllByRole('checkbox')).toHaveLength(4);
    useProjectsStore.setState({ projects: useProjectsStore.getState().projects.map((p) => (p.id === 'proj-harbor' ? { ...p, allowedAccountIds: ['acc-claude'] } : p)) });
    await act(tick);
    fireEvent.click(within(screen.getByRole('group', { name: 'Allowed accounts' })).getAllByRole('checkbox')[0]!);
    expect(useAppStore.getState().notices.at(-1)?.message).toBe('Keep at least one account allowed');
  });
});
