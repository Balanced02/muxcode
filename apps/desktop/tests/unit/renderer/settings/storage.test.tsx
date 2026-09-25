// @vitest-environment jsdom
// Settings › Storage (ARCHITECTURE §5.8c, DESIGN §6.18) against the mock backend. The section exists to undo one bug, so that is what
// these tests pin: an archived session is in NO other list, so this list must show it, must say what it still costs on disk, and must
// offer both ways out — Restore, which starts nothing, and the same preview-gated delete the sidebar uses. Placeholder data only.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { StorageSection } from '../../../../src/renderer/src/components/settings/StorageSection';
import { api } from '../../../../src/renderer/src/lib/api';
import { connectStoreEvents } from '../../../../src/renderer/src/lib/bootstrap';
import { MOCK_ROUTINE_CONVERSATION_ID } from '../../../../src/renderer/src/mock/data';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { installDomShims } from '../session/fixtures';

let stopEvents: () => void;

beforeAll(async () => {
  installDomShims();
  await useAppStore.getState().load();
  stopEvents = connectStoreEvents();
});
afterAll(() => stopEvents());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const section = () => screen.getByTestId('storage-section');
const rows = () => screen.getAllByTestId(/^archived-row-/);

describe('Settings › Storage › Archived', () => {
  it('is a section of Settings that says archiving deletes nothing and is the only list', async () => {
    render(<SettingsView />);
    const region = await screen.findByRole('region', { name: 'Storage' });
    expect(region.getAttribute('data-testid')).toBe('storage-section');
    expect(region.textContent).toContain('Nothing on disk is touched, so this is the only list it');
  });

  it('lists every archived session, newest first, with what it still holds on disk', async () => {
    render(<StorageSection />);
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    // The mock archives two Harbor/Tempo sessions; the newer archivedAt comes first.
    expect(rows().map((r) => within(r).getByTitle(/./).textContent)).toEqual(['Shift swap rules', 'Legacy importer spike']);
    const first = rows()[0]!;
    expect(first.textContent).toContain('Harbor');
    expect(first.textContent).toMatch(/Archived \w/);   // a date once it is days old, not a bare "8d"
    expect(first.textContent).toMatch(/\d+(\.\d+)?\s?(B|KB|MB|GB)/);   // the size is stated, not implied
    // The total is in the section header, so "nothing was deleted" is followed by a number.
    expect(section().textContent).toMatch(/2 sessions ·/);
  });

  it('Restore calls conversations.unarchive, starts nothing, and drops the row', async () => {
    const unarchive = vi.spyOn(api.conversations, 'unarchive');
    const send = vi.spyOn(api.conversations, 'send');
    const remove = vi.spyOn(api.conversations, 'remove');
    render(<StorageSection />);
    await waitFor(() => expect(rows().length).toBe(2));

    fireEvent.click(within(rows()[0]!).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(rows().length).toBe(1));
    expect(unarchive).toHaveBeenCalledTimes(1);
    // Restoring is not resuming, and it is certainly not deleting.
    expect(send).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    const notice = useAppStore.getState().notices.at(-1);
    expect(notice?.message).toBe('Restored “Shift swap rules”');
    // It names where the session is back, and says nothing was started.
    expect(notice?.detail).toBe("It's back in the sidebar. Nothing was started.");
  });

  it("restoring a routine's run says it is back on Routines › Runs, since that is the list it is in (DESIGN §6.11)", async () => {
    await api.conversations.archive(MOCK_ROUTINE_CONVERSATION_ID);
    render(<StorageSection />);
    const row = await screen.findByTestId(`archived-row-${MOCK_ROUTINE_CONVERSATION_ID}`);
    fireEvent.click(within(row).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(screen.queryByTestId(`archived-row-${MOCK_ROUTINE_CONVERSATION_ID}`)).toBeNull());
    const notice = useAppStore.getState().notices.at(-1);
    expect(notice?.message).toMatch(/^Restored “Morning PR summary · /);
    expect(notice?.detail).toBe("It's back on Routines › Runs. Nothing was started.");
  });

  it('the row menu deletes through the same preview-gated dialog as the sidebar', async () => {
    const previewRemove = vi.spyOn(api.conversations, 'previewRemove');
    render(<StorageSection />);
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));

    // Radix opens its trigger on keydown/pointerdown, not a bare click.
    fireEvent.keyDown(within(rows()[0]!).getByRole('button', { name: /actions$/ }), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete session and transcripts/ }));
    // The dialog asks main what it would destroy before it offers the button, exactly as it does from the sidebar.
    await waitFor(() => expect(previewRemove).toHaveBeenCalled());
    expect(await screen.findByTestId('remove-session')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Delete permanently' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Settings › Storage › sessions nothing claims', () => {
  const openReview = async () => {
    render(<StorageSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Review…' }));
    // The review, not just its dialog: the panel opens on a busy skeleton until the scan answers, and every test below reads the
    // scan's rows, counts and filter at once. Under load the scan could still be pending when the panel first appeared.
    await waitFor(() => expect(within(screen.getByTestId('stale-sessions')).getByTestId('stale-counts')).toBeTruthy());
    return screen.getByTestId('stale-sessions');
  };

  it('states the counts out loud, so an empty list is never mistaken for an empty disk', async () => {
    const panel = await openReview();
    // 312 on disk, 271 claimed, 3 live, 3 unclaimed — every session on disk accounted for in one of four ways.
    const counts = within(panel).getByTestId('stale-counts').textContent ?? '';
    expect(counts).toContain('312 sessions on disk across 3 profiles');
    expect(counts).toContain('MuxCode lists 271');
    expect(counts).toContain('open in another Claude Code right now');
    expect(panel.textContent).toContain('they do not go to the Trash');
  });

  it('nothing is ticked on open, and a row that cannot be deleted says why with its tick disabled', async () => {
    const panel = await openReview();
    fireEvent.click(within(panel).getByRole('radio', { name: 'All' }));

    for (const box of within(panel).getAllByRole('checkbox')) expect(box.getAttribute('aria-checked') ?? box.getAttribute('data-state')).not.toBe('true');
    expect((screen.getByRole('button', { name: 'Delete…' }) as HTMLButtonElement).disabled).toBe(true);

    const linked = screen.getByTestId(/^stale-row-.*e0003$/);
    expect(linked.textContent).toContain('symbolic link');
    expect((within(linked).getByRole('checkbox') as HTMLButtonElement).disabled).toBe(true);
  });

  it('"older than" is a filter on the view, never a criterion: All shows the newer row too', async () => {
    const panel = await openReview();
    // The symlinked fixture is 8 days old, so the 30-day default hides it and All brings it back.
    expect(screen.queryByTestId(/^stale-row-.*e0003$/)).toBeNull();
    fireEvent.click(within(panel).getByRole('radio', { name: 'All' }));
    expect(screen.getByTestId(/^stale-row-.*e0003$/)).toBeTruthy();
  });

  it('ticking a row and confirming sends exactly the reviewed paths, and the notice reports what went', async () => {
    const remove = vi.spyOn(api.storage, 'remove');
    const panel = await openReview();
    const row = screen.getByTestId(/^stale-row-.*e0001$/);
    fireEvent.click(within(row).getByRole('checkbox'));
    expect(screen.getByRole('button', { name: /^Delete 1 session…$/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /^Delete 1 session…$/ }));
    const confirm = await screen.findByTestId('remove-stale');
    // The same promise, in the same voice, as deleting a session MuxCode does know about — plus the one difference.
    expect(confirm.textContent).toContain('MuxCode has no record of any of them');
    expect(confirm.textContent).toContain("can't be resumed afterwards");
    expect(within(confirm).getByRole('region', { name: 'Transcripts that are deleted' })).toBeTruthy();
    expect(within(confirm).getByRole('region', { name: 'Copies of your own files that are deleted' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    await waitFor(() => expect(remove).toHaveBeenCalled());
    const reviewed = remove.mock.calls[0]![0];
    expect(reviewed.sessions).toHaveLength(1);
    // Exactly the paths the dialog listed travel back: main deletes nothing that was not on screen.
    expect(reviewed.sessions[0]!.paths).toEqual([
      '/Users/alex/.claude/projects/-Users-alex-Projects-atlas/00000000-0000-4000-9000-0000000e0001.jsonl',
      '/Users/alex/.claude/projects/-Users-alex-Projects-atlas/00000000-0000-4000-9000-0000000e0001',
      '/Users/alex/.claude/file-history/00000000-0000-4000-9000-0000000e0001',
    ]);
    await waitFor(() => expect(useAppStore.getState().notices.at(-1)?.message).toContain('Deleted 1 session'));
  });
});
