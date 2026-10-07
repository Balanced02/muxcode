// The facts about a background task the Agents views share (DESIGN §6.1; contract A1): whether it is still live, how long it has
// run, whether the app can stop it, and why it stopped. Pure: no React, no api. Reads BackgroundTask leniently; every field is optional
// on the wire.

import type { BackgroundTask, BgStatus, BgStopReason } from '../transcript/background';

/** A live (non-terminal) status: still running/queued/paused. `ended` is terminal (parent gone). */
export function isTaskLive(status: BgStatus): boolean {
  return status === 'running' || status === 'queued' || status === 'paused';
}

/**
 * Elapsed time of the run shown: the reported duration, else now − startedAt (running) or endedAt − startedAt (finished). A resumed
 * task (`runs` > 1) counts from `runStartedAt` instead, and its reported duration is not used: the CLI's `duration_ms` counts from the
 * task's first start (TF 5.8), so it would put the earlier runs and the gaps between them into this one.
 */
export function elapsedMs(task: BackgroundTask, now: number): number | undefined {
  const end = isTaskLive(task.status) ? now : task.endedAt ?? now;
  if ((task.runs ?? 1) > 1 && task.runStartedAt != null) return Math.max(0, end - task.runStartedAt);
  if (task.usage?.durationMs != null) return task.usage.durationMs;
  if (task.startedAt == null) return undefined;
  return Math.max(0, end - task.startedAt);
}

/** Whether this task can be stopped from the app: a live in-process task (chat). Disk/transcript tasks are read-only. */
export function canStopTask(task: BackgroundTask): boolean {
  return task.source === 'live' && isTaskLive(task.status);
}

/**
 * What Stop all stops (the terminal's Ctrl+X Ctrl+K), in list order: every backgrounded task the app can stop, agents, workflows and
 * commands alike. A foreground one (`background: false`: the running turn's own Bash or sub-agent, TF 5.8) is the turn's, which goes
 * on, and an ambient one is hidden from the owner. The Mac's Agents header and the phone's wall run this one filter, so the two
 * cannot stop different things.
 */
export function stopAllTasks(tasks: readonly BackgroundTask[]): BackgroundTask[] {
  return tasks.filter((t) => canStopTask(t) && !t.ambient && t.background !== false);
}

const STOP_REASON_TEXT: Readonly<Record<BgStopReason, string>> = {
  time_limit: 'Stopped at its background time limit',
  worker_restart: 'Stopped when its process restarted',
};

/** The reason line under a stopped task ("Stopped at its background time limit"), or undefined when the CLI gave no reason. */
export function stopReasonText(reason: BgStopReason | undefined): string | undefined {
  return reason ? STOP_REASON_TEXT[reason] : undefined;
}
