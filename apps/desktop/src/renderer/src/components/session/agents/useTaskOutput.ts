// The List's Output block for a background shell (DESIGN §6.1 List view; ARCHITECTURE §5.8 conversations.taskOutput, §6): the tail of
// what the command printed, read through `conversations.taskOutput` (get_task_output on the session's live process, CLI 2.1.292+).
//
// The Agents tab's one poll besides the terminal disk refresh: once a second, and only while the row is expanded, the window is visible
// and the task is live. A task that ends while its row is open gets one last read (the CLI's closing "[exited with code N]" or
// "[killed]" line), and opening a finished task's row reads once. An answer that will not change — 'unsupported', 'not-live',
// 'unknown-task', 'unavailable' — stops it for that task, keeping any output already shown (the session's process exiting under that last
// read answers 'not-live'). A read that fails (a control timeout, the session gone) is followed by the next poll while the task runs; an
// ended task has no poll, so it is tried again TASK_OUTPUT_RETRIES times and then says the read failed. It stops on collapse, on unmount
// and on a conversation change, and a read that lands after any of them is dropped.

import { useEffect, useRef, useState } from 'react';
import { taskOutputLines, type TaskOutputUnavailable } from '@shared/agents/taskOutput';
import { isTaskLive } from '@shared/agents/tasks';
import type { BackgroundTask } from '@shared/transcript/background';
import { api } from '../../../lib/api';

/** How often an open, visible, live shell's output is read. */
export const TASK_OUTPUT_POLL_MS = 1_000;
/** How many more times an ended task's failed read is tried, TASK_OUTPUT_POLL_MS apart. */
export const TASK_OUTPUT_RETRIES = 2;

export type TaskOutputView =
  | { state: 'loading' }
  | { state: 'ready'; lines: string[]; dropped: number; truncated: boolean; totalBytes: number; at: number }
  | { state: 'unavailable'; reason: TaskOutputUnavailable }
  /** An ended task's reads failed, the retries too: closing and opening the row tries again. */
  | { state: 'failed' };

function documentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(documentVisible);
  useEffect(() => {
    const update = () => setVisible(documentVisible());
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  return visible;
}

/** The output of `task` while `enabled` (its row is expanded); undefined while it is not. */
export function useTaskOutput(conversationId: string, task: Pick<BackgroundTask, 'id' | 'status'>, enabled: boolean): TaskOutputView | undefined {
  const live = isTaskLive(task.status);
  const visible = useDocumentVisible();
  const key = `${conversationId}\u0000${task.id}`;
  const [view, setView] = useState<{ key: string; view: TaskOutputView } | undefined>(undefined);
  /** The task whose answer will not change: nothing is asked for it again. */
  const settled = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!enabled || settled.current === key) return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      if (retry !== undefined) clearTimeout(retry);
      retry = undefined;
    };
    const read = async () => {
      if (inFlight || cancelled) return;
      inFlight = true;
      try {
        const r = await api.conversations.taskOutput(conversationId, task.id);
        if (cancelled) return;
        if (!r.ok) {
          settled.current = key;
          stop();
          // Output already on screen stays (the process exiting under the last read answers not-live); otherwise say why there is none.
          setView((prev) => (prev?.key === key && prev.view.state === 'ready' ? prev : { key, view: { state: 'unavailable', reason: r.reason } }));
          return;
        }
        const { lines, dropped } = taskOutputLines(r.output, r.truncated);
        setView({ key, view: { state: 'ready', lines, dropped, truncated: r.truncated, totalBytes: r.totalBytes, at: r.at } });
      } catch {
        // A timeout or a lost process: keep what is on screen. Live, the next poll may do better; ended, no poll comes, so try again a
        // little later, and after the retries say so rather than read "Reading the output…" for good.
        if (cancelled || live) return;
        failures += 1;
        if (failures <= TASK_OUTPUT_RETRIES) retry = setTimeout(() => void read(), TASK_OUTPUT_POLL_MS);
        else setView((prev) => (prev?.key === key && prev.view.state === 'ready' ? prev : { key, view: { state: 'failed' } }));
      } finally {
        inFlight = false;
      }
    };
    // Live: read now and every second, but only while the window can be seen. Ended: the one last read.
    if (!live || visible) void read();
    if (live && visible) timer = setInterval(() => void read(), TASK_OUTPUT_POLL_MS);
    return () => {
      cancelled = true;
      stop();
    };
  }, [conversationId, task.id, key, enabled, live, visible]);

  if (!enabled) return undefined;
  return view?.key === key ? view.view : { state: 'loading' };
}
