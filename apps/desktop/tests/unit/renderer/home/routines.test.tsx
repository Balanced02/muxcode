// @vitest-environment jsdom
// Routines page and dialog (DESIGN §6.11 · ARCHITECTURE §6, §5.17): a card per routine (schedule in words, project · account, next run,
// latest run and "All runs (N)"), pause / resume, Run now (a skipped run warns), delete with confirmation, and the New / Edit dialog with the
// live schedule preview and cron validation.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoutineRun, RoutineView } from '@shared/routines';
import { RoutineDialog } from '../../../../src/renderer/src/components/routines/RoutineDialog';
import { RoutinesView } from '../../../../src/renderer/src/components/routines/RoutinesView';
import { api } from '../../../../src/renderer/src/lib/api';
import { MOCK_ACCOUNT_IDS, MOCK_PROJECT_IDS } from '../../../../src/renderer/src/mock/data';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useRoutinesStore } from '../../../../src/renderer/src/state/routinesStore';
import { seedStores, stubDom, tick } from './fixtures';

const HOUR = 3_600_000;

function routine(o: Partial<RoutineView> = {}): RoutineView {
  const now = Date.now();
  return {
    id: 'routine-pr-summary', name: 'Morning PR summary', projectId: MOCK_PROJECT_IDS.harbor, accountId: MOCK_ACCOUNT_IDS.work,
    prompt: 'Summarise the pull requests opened since yesterday morning.\nFlag anything that needs my review.',
    permissionMode: 'acceptEdits', schedule: { kind: 'weekdays', time: '09:00' }, enabled: true, createdAt: now - 48 * HOUR, updatedAt: now - 48 * HOUR,
    nextRunAt: now + 5 * HOUR,
    runs: [
      { id: 'run-2', at: now - 3 * HOUR, scheduledFor: now - 3 * HOUR, trigger: 'schedule', status: 'started', conversationId: 'conv-carer-home' },
      { id: 'run-1', at: now - 27 * HOUR, trigger: 'catchup', status: 'skipped', reason: 'claude-work is limited · resets 2:00 PM' },
    ],
    ...o,
  };
}

async function renderView(list: RoutineView[]) {
  vi.spyOn(api.routines, 'list').mockResolvedValue(list);
  render(<RoutinesView />);
  await act(tick);
}

describe('RoutinesView', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    window.location.hash = '#/routines';
    seedStores();
    useRoutinesStore.setState({ routines: [], status: 'idle' });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('a card per routine: schedule in words, project · account, next run, the first line of the prompt, latest run and All runs', async () => {
    await renderView([routine()]);
    const card = screen.getByRole('article', { name: 'Morning PR summary' });
    expect(within(card).getByText('Weekdays at 9:00 AM')).toBeTruthy();
    expect(within(card).getByText('Harbor · claude-work')).toBeTruthy();
    expect(within(card).getByTestId('routine-next').textContent).toMatch(/^Next run /);
    expect(within(card).getByText('Summarise the pull requests opened since yesterday morning.')).toBeTruthy();
    expect(screen.getByText(/^1 active of 1/)).toBeTruthy();

    expect(within(card).getAllByTestId('routine-run')).toHaveLength(1);
    expect(within(card).getByTestId('routine-run').textContent).toMatch(/^Started.*Scheduled.*Open session$/);
    expect(within(card).queryByRole('button', { name: /History/ })).toBeNull();

    fireEvent.click(within(card).getAllByRole('button', { name: 'Open session' })[0]!);
    expect(window.location.hash).toBe('#/s/conv-carer-home');
    // The older runs are on the Runs tab (routineRuns.test.tsx): "All runs (N)" opens it filtered to this routine.
    fireEvent.click(within(card).getByRole('button', { name: /^All runs \(\d+\)$/ }));
    expect(window.location.hash).toBe('#/routines/runs');
    expect(useRoutinesStore.getState().runsFilter).toBe('routine-pr-summary');
  });

  it('paused and manual routines say so; removed projects and accounts are named as removed', async () => {
    await renderView([
      routine({ enabled: false, nextRunAt: undefined }),
      routine({ id: 'r-manual', name: 'Release notes', schedule: { kind: 'manual' }, nextRunAt: undefined, runs: [], projectId: 'gone', accountId: 'gone' }),
    ]);
    const paused = screen.getByRole('article', { name: 'Morning PR summary' });
    expect(within(paused).getByTestId('routine-next').textContent).toBe('Paused');
    expect(within(paused).getByRole('switch', { name: 'Resume Morning PR summary' }).getAttribute('aria-checked')).toBe('false');
    const manual = screen.getByRole('article', { name: 'Release notes' });
    expect(within(manual).getByTestId('routine-next').textContent).toBe('Runs when you press Run now');
    expect(within(manual).getByText('Removed project · Removed account')).toBeTruthy();
    expect(within(manual).queryByTestId('routine-run')).toBeNull();
    expect(screen.getByText(/^1 active of 2/)).toBeTruthy();
  });

  it('the switch pauses a routine; Run now runs it and warns when the run was skipped', async () => {
    await renderView([routine()]);
    const update = vi.spyOn(api.routines, 'update').mockResolvedValue(routine({ enabled: false }));
    fireEvent.click(screen.getByRole('switch', { name: 'Pause Morning PR summary' }));
    await act(tick);
    expect(update).toHaveBeenCalledWith('routine-pr-summary', { enabled: false });

    const skipped: RoutineRun = { id: 'run-3', at: Date.now(), trigger: 'manual', status: 'skipped', reason: 'claude-work needs to be connected again' };
    const runNow = vi.spyOn(api.routines, 'runNow').mockResolvedValue(skipped);
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }));
    await act(tick);
    expect(runNow).toHaveBeenCalledWith('routine-pr-summary');
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'warn', message: 'The routine was skipped', detail: 'claude-work needs to be connected again' });
  });

  it('Delete asks first, then removes the routine', async () => {
    await renderView([routine()]);
    const remove = vi.spyOn(api.routines, 'remove').mockResolvedValue(undefined);
    const trigger = screen.getByRole('button', { name: 'More actions for Morning PR summary' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'Enter' });
    await act(tick);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await act(tick);
    const dialog = await screen.findByRole('dialog', { name: 'Delete “Morning PR summary”?' });
    expect(within(dialog).getByText("It won't run again. Sessions from earlier runs stay.")).toBeTruthy();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete routine' }));
    await act(tick);
    expect(remove).toHaveBeenCalledWith('routine-pr-summary');
  });

  it('no routines: the empty state offers New routine', async () => {
    await renderView([]);
    expect(screen.getByText('No routines yet')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'New routine' }).at(-1)!);
    await act(tick);
    expect(await screen.findByRole('dialog', { name: 'New routine' })).toBeTruthy();
  });
});

describe('RoutineDialog', () => {
  beforeAll(stubDom);
  beforeEach(() => {
    seedStores();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('New: Create stays off until named and instructed; the preview follows the schedule; cron errors block saving', async () => {
    const onClose = vi.fn();
    const create = vi.spyOn(api.routines, 'create').mockImplementation(async (input) => routine({ ...input, id: 'r-new', runs: [] }));
    render(<RoutineDialog open onClose={onClose} />);
    await act(tick);
    const save = () => screen.getByTestId('routine-save') as HTMLButtonElement;
    const preview = () => screen.getByTestId('routine-schedule-preview');
    expect(save().disabled).toBe(true);
    expect(preview().textContent).toMatch(/^Weekdays at 9:00 AM · next run /);

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: '  Nightly dependency check ' } });
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'List outdated dependencies.' } });
    expect(save().disabled).toBe(false);

    fireEvent.click(screen.getByRole('radio', { name: 'Hourly' }));
    fireEvent.change(screen.getByLabelText('At minute'), { target: { value: '15' } });
    expect(preview().textContent).toMatch(/^Every hour at :15 · next run /);
    fireEvent.click(screen.getByRole('radio', { name: 'Manual' }));
    expect(preview().textContent).toBe('Runs only when you press Run now.');

    fireEvent.click(screen.getByRole('radio', { name: 'Cron' }));
    fireEvent.change(screen.getByLabelText('Cron expression'), { target: { value: '0 9 * * MON' } });
    expect(screen.getByRole('alert').textContent).toBe('“MON” isn\'t valid in the day of week field');
    expect(save().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Cron expression'), { target: { value: '*/30 * * * *' } });
    expect(preview().textContent).toMatch(/^Every 30 minutes · next run /);

    fireEvent.click(save());
    await act(tick);
    expect(create).toHaveBeenCalledWith({
      name: 'Nightly dependency check', prompt: 'List outdated dependencies.', projectId: MOCK_PROJECT_IDS.harbor, accountId: MOCK_ACCOUNT_IDS.work,
      schedule: { kind: 'cron', expression: '*/30 * * * *' }, permissionMode: 'default', enabled: true, model: '',
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('Edit: the form starts from the routine; Save updates it; a failed save keeps the dialog open', async () => {
    const onClose = vi.fn();
    const r = routine({ schedule: { kind: 'weekly', time: '16:30', weekday: 5 }, model: 'claude-opus-4-8' });
    const update = vi.spyOn(api.routines, 'update').mockRejectedValueOnce(new Error('Pick a project for the routine'));
    render(<RoutineDialog open routine={r} onClose={onClose} />);
    await act(tick);
    expect(screen.getByRole('dialog', { name: 'Edit routine' })).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Morning PR summary');
    expect((screen.getByLabelText('Time') as HTMLInputElement).value).toBe('16:30');
    expect(screen.getByTestId('routine-schedule-preview').textContent).toMatch(/^Every Friday at 4:30 PM · next run /);

    fireEvent.click(screen.getByTestId('routine-save'));
    await act(tick);
    expect(update).toHaveBeenCalledWith('routine-pr-summary', expect.objectContaining({
      name: 'Morning PR summary', schedule: { kind: 'weekly', time: '16:30', weekday: 5 }, model: 'claude-opus-4-8', permissionMode: 'acceptEdits',
    }));
    expect(onClose).not.toHaveBeenCalled();
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({ level: 'error', message: "Couldn't save the routine", detail: 'Pick a project for the routine' });

    update.mockResolvedValueOnce(r);
    fireEvent.click(screen.getByTestId('routine-save'));
    await act(tick);
    expect(onClose).toHaveBeenCalled();
  });
});
