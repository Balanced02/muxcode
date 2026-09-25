// The three facts about a background task the Agents views share (DESIGN §6.1; contract A1): whether it is still live, how long it has
// run, and whether the app can stop it. Pure: no React, no api. Reads BackgroundTask leniently; every field is optional on the wire.

import type { BackgroundTask, BgStatus } from '../transcript/background';

/** A live (non-terminal) status: still running/queued/paused. `ended` is terminal (parent gone). */
export function isTaskLive(status: BgStatus): boolean {
  return status === 'running' || status === 'queued' || status === 'paused';
}

/** Elapsed time: the reported duration, else now − startedAt (running) or endedAt − startedAt (finished). */
export function elapsedMs(task: BackgroundTask, now: number): number | undefined {
  if (task.usage?.durationMs != null) return task.usage.durationMs;
  if (task.startedAt == null) return undefined;
  const end = isTaskLive(task.status) ? now : task.endedAt ?? now;
  return Math.max(0, end - task.startedAt);
}

/** Whether this task can be stopped from the app: a live in-process task (chat). Disk/transcript tasks are read-only. */
export function canStopTask(task: BackgroundTask): boolean {
  return task.source === 'live' && isTaskLive(task.status);
}
