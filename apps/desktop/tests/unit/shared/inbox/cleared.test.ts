// "Cleared today" log (DESIGN §6.8 Inbox): today only (local midnight), newest first, capped, and lenient about what storage holds.
import { describe, expect, it } from 'vitest';
import {
  CLEARED_CAP, appendCleared, parseClearedLog, startOfLocalDay, todayEntries, type ClearedEntry,
} from '@shared/inbox/cleared';

const noon = new Date(2026, 8, 24, 12, 0, 0).getTime();
const entry = (id: string, at: number, o: Partial<ClearedEntry> = {}): ClearedEntry =>
  ({ id, at, conversationId: `conv-${id}`, title: `Session ${id}`, verb: 'Allowed', ...o });

describe('clearedLog', () => {
  it('keeps today (local midnight) newest first; a day rollover drops yesterday', () => {
    const midnight = startOfLocalDay(noon);
    expect(new Date(midnight).getHours()).toBe(0);
    const list = [entry('a', midnight - 1), entry('b', midnight + 1), entry('c', noon - 1_000)];
    expect(todayEntries(list, noon).map((e) => e.id)).toEqual(['c', 'b']);
    const tomorrow = noon + 24 * 3600_000;
    expect(todayEntries(list, tomorrow)).toEqual([]);
  });

  it('appends newest first and caps the log', () => {
    let list: ClearedEntry[] = [];
    for (let i = 0; i < CLEARED_CAP + 5; i++) list = appendCleared(list, entry(String(i), noon - 100_000 + i), noon);
    expect(list).toHaveLength(CLEARED_CAP);
    expect(list[0]!.id).toBe(String(CLEARED_CAP + 4));
  });

  it('parses leniently: bad JSON and wrong shapes give nothing; malformed entries are dropped; optional fields kept', () => {
    expect(parseClearedLog(null, noon)).toEqual([]);
    expect(parseClearedLog('{not json', noon)).toEqual([]);
    expect(parseClearedLog('{"a":1}', noon)).toEqual([]);
    const raw = JSON.stringify([
      entry('ok', noon - 5_000, { tool: 'Bash', target: 'npm run migrate' }),
      { ...entry('bad-verb', noon - 1_000), verb: 'Exploded' },
      { id: 'no-at', conversationId: 'c', title: 't', verb: 'Allowed' },
      'string',
      null,
      entry('old', noon - 48 * 3600_000),
    ]);
    expect(parseClearedLog(raw, noon)).toEqual([entry('ok', noon - 5_000, { tool: 'Bash', target: 'npm run migrate' })]);
  });
});

describe("the phone's time-limit verbs", () => {
  it('"Asked Claude" and "Left stopped" are kept; a log that names a verb this build does not know drops just that entry', () => {
    const raw = JSON.stringify([
      entry('asked', noon - 3_000, { verb: 'Asked Claude' }),
      entry('left', noon - 2_000, { verb: 'Left stopped' }),
      { ...entry('later', noon - 1_000), verb: 'Moved to a terminal' },
    ]);
    expect(parseClearedLog(raw, noon).map((e) => e.verb)).toEqual(['Left stopped', 'Asked Claude']);
  });
});
