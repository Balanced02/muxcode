// The Output block's lines (@shared/agents/taskOutput): get_task_output's raw 8 KiB tail made readable (TF 5.8). Placeholder output only.
import { describe, expect, it } from 'vitest';
import { TASK_OUTPUT_MAX_LINES, taskOutputLines } from '@shared/agents/taskOutput';

describe('taskOutputLines', () => {
  it('strips escape codes, reduces \\r redraws, drops the empty line after the last newline and keeps the CLI\'s closing line', () => {
    const out = '\x1b[32m✓\x1b[39m ready in 312 ms\r\nbuilding 10%\rbuilding 100%\nfrom-A\n\n[exited with code 0]\n';
    expect(taskOutputLines(out, false)).toEqual({ lines: ['✓ ready in 312 ms', 'building 100%', 'from-A', '', '[exited with code 0]'], dropped: 0 });
  });

  it('nothing written yet is no lines', () => {
    expect(taskOutputLines('', false)).toEqual({ lines: [], dropped: 0 });
  });

  it('a truncated tail loses its partial first line (the 8 KiB cut lands mid-line)', () => {
    expect(taskOutputLines('ck-41\ntick-42\ntick-43\n', true)).toEqual({ lines: ['tick-42', 'tick-43'], dropped: 1 });
    expect(taskOutputLines('one long line with no newline', true)).toEqual({ lines: ['one long line with no newline'], dropped: 0 });
  });

  it('keeps at most `max` lines, the newest', () => {
    const many = `${Array.from({ length: TASK_OUTPUT_MAX_LINES + 5 }, (_, i) => `line ${i}`).join('\n')}\n`;
    const r = taskOutputLines(many, false);
    expect(r.lines).toHaveLength(TASK_OUTPUT_MAX_LINES);
    expect(r.lines[0]).toBe('line 5');
    expect(r.dropped).toBe(5);
    expect(taskOutputLines('a\nb\nc\n', false, 2)).toEqual({ lines: ['b', 'c'], dropped: 1 });
  });
});
