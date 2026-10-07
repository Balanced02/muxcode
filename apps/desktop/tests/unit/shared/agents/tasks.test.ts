// The task facts every Agents view shares (@shared/agents/tasks: the desktop's list, Graph and Office, and the phone's wall): which
// statuses are live, how long a task has run, which tasks the app may stop (one, or all at once), and why one stopped. Pure; `now` is
// passed in.
import { describe, expect, it } from 'vitest';
import { canStopTask, elapsedMs, isTaskLive, stopAllTasks, stopReasonText } from '@shared/agents/tasks';
import type { BackgroundTask } from '@shared/transcript/background';

const NOW = 1_800_000_000_000;
const task = (o: Partial<BackgroundTask> = {}): BackgroundTask =>
  ({ id: 't1', kind: 'agent', status: 'running', background: true, title: 'Add the repeat helper', source: 'live', ...o });

describe('agent task facts', () => {
  it('running, queued and paused are live; everything that ended is not', () => {
    expect((['running', 'queued', 'paused'] as const).map(isTaskLive)).toEqual([true, true, true]);
    expect((['completed', 'failed', 'stopped', 'ended'] as const).map(isTaskLive)).toEqual([false, false, false, false]);
  });

  it('elapsed: the reported duration first, then now or the end, never negative, unknown without a start', () => {
    expect(elapsedMs(task({ usage: { durationMs: 42_000 }, startedAt: NOW - 90_000 }), NOW)).toBe(42_000);
    expect(elapsedMs(task({ startedAt: NOW - 90_000 }), NOW)).toBe(90_000);
    expect(elapsedMs(task({ status: 'completed', startedAt: NOW - 90_000, endedAt: NOW - 30_000 }), NOW)).toBe(60_000);
    expect(elapsedMs(task({ startedAt: NOW + 5_000 }), NOW)).toBe(0);
    expect(elapsedMs(task(), NOW)).toBeUndefined();
  });

  it('only a live task of the live session can be stopped: disk and transcript tasks are read-only', () => {
    expect(canStopTask(task())).toBe(true);
    expect(canStopTask(task({ status: 'completed' }))).toBe(false);
    expect(canStopTask(task({ source: 'disk' }))).toBe(false);
    expect(canStopTask(task({ source: 'transcript' }))).toBe(false);
  });

  it('Stop all takes every backgrounded task the app can stop, never the running turn\'s own foreground work (TF 5.8)', () => {
    const tasks = [
      task({ id: 'ag' }),
      task({ id: 'wf', kind: 'workflow' }),
      task({ id: 'b00000001', kind: 'shell' }),
      task({ id: 'fg', background: false }),            // the turn's own Bash or sub-agent: the turn's, which goes on
      task({ id: 'done', status: 'completed' }),
      task({ id: 'disk', source: 'disk' }),
      task({ id: 'amb', ambient: true }),
      task({ id: 'q', status: 'queued' }),
    ];
    expect(stopAllTasks(tasks).map((t) => t.id)).toEqual(['ag', 'wf', 'b00000001', 'q']);
    // A task from a Mac that sent no `background` flag is treated as backgrounded, as the header always did.
    expect(stopAllTasks([{ ...task({ id: 'nf' }), background: undefined as unknown as boolean }]).map((t) => t.id)).toEqual(['nf']);
    expect(stopAllTasks([])).toEqual([]);
  });

  it('elapsed of a resumed task counts from its run, never from the CLI duration that spans every run (TF 5.8)', () => {
    const resumed = { startedAt: NOW - 600_000, runs: 2, runStartedAt: NOW - 20_000 };
    expect(elapsedMs(task(resumed), NOW)).toBe(20_000);
    // Finished: the run's end − its start, though the CLI's duration_ms counts from the first start.
    expect(elapsedMs(task({ ...resumed, status: 'completed', endedAt: NOW - 5_000, usage: { durationMs: 595_000 } }), NOW)).toBe(15_000);
    // One run: the reported duration still wins.
    expect(elapsedMs(task({ runs: 1, runStartedAt: NOW - 20_000, usage: { durationMs: 7_000 } }), NOW)).toBe(7_000);
  });

  it('words why a task stopped, and nothing without a reason', () => {
    expect(stopReasonText('time_limit')).toBe('Stopped at its background time limit');
    expect(stopReasonText('worker_restart')).toBe('Stopped when its process restarted');
    expect(stopReasonText(undefined)).toBeUndefined();
  });
});
