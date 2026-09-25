// The three task facts every Agents view shares (@shared/agents/tasks: the desktop's list, Graph and Office, and the phone's wall):
// which statuses are live, how long a task has run, and which tasks the app may stop. Pure; `now` is passed in.
import { describe, expect, it } from 'vitest';
import { canStopTask, elapsedMs, isTaskLive } from '@shared/agents/tasks';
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
});
