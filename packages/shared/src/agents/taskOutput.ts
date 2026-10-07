// The tail of a background shell's output (ARCHITECTURE §4 conversations.taskOutput, §5.8; TF 5.8 get_task_output). Pure: no node, no
// React, no api — the List's Output block renders `taskOutputLines`, and the phone may one day.
//
// CLI 2.1.292 answers `get_task_output` with at most the LAST 8 KiB of what the command wrote, escape sequences included, `truncated`
// when that is only the end of a longer output, and, once the command ended, a closing line the CLI adds ("[exited with code 0]",
// "[killed]"). It is read from the session's live process only; MuxCode never opens the task's output_file.

import { stripAnsi } from '../transcript/tools';

/** Why no output could be read (ARCHITECTURE §4): the session has no live chat process; the CLI predates get_task_output (2.1.284);
 *  the CLI knows no shell by that id (an agent's id, or one from another process); the connection refuses it (a redacting lane). */
export type TaskOutputUnavailable = 'not-live' | 'unsupported' | 'unknown-task' | 'unavailable';

export type TaskOutputResult =
  | { ok: true; output: string; totalBytes: number; truncated: boolean; at: number }
  | { ok: false; reason: TaskOutputUnavailable };

/** The most lines `taskOutputLines` keeps (the newest). 8 KiB of short lines is about this many. */
export const TASK_OUTPUT_MAX_LINES = 400;

export interface TaskOutputLines {
  /** Plain text lines, oldest first; the CLI's closing "[exited with code N]" line is kept. */
  lines: string[];
  /** Older lines left out: the partial first line of a cut tail, and any beyond `max`. */
  dropped: number;
}

/**
 * The output as lines to draw: ANSI escapes removed and `\r` redraws reduced to what a terminal would show (tools.ts `stripAnsi`), the
 * partial first line of a truncated tail dropped (the 8 KiB cut lands mid-line), the empty line after the final newline dropped, and at
 * most `max` lines, the newest.
 */
export function taskOutputLines(output: string, truncated: boolean, max = TASK_OUTPUT_MAX_LINES): TaskOutputLines {
  const text = stripAnsi(output);
  if (!text) return { lines: [], dropped: 0 };
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  let dropped = 0;
  if (truncated && lines.length > 1) {
    lines.shift();
    dropped++;
  }
  if (lines.length > max) {
    dropped += lines.length - max;
    lines.splice(0, lines.length - max);
  }
  return { lines, dropped };
}
