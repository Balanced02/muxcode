// Routine schedules (src/shared/routines.ts; TF 5.11): the CLI's cron dialect, presets, next / latest slots, the due decision
// (on time, one catch-up for a missed slot within 7 days, older slots dropped) and the wording. Local-time dates, so any timezone works.
import { describe, expect, it } from 'vitest';
import {
  CATCH_UP_WINDOW_MS, describeSchedule, dueDecision, formatTimeOfDay, latestSlotAtOrBefore, nextRunAfter, parseCron, scheduleCron,
  scheduleError, type RoutineSchedule,
} from '@shared/routines';

const at = (month: number, day: number, h = 0, m = 0, s = 0) => new Date(2026, month - 1, day, h, m, s).getTime();   // 2026-09-17 is a Thursday
const show = (t: number | undefined) => (t === undefined ? 'none' : new Date(t).toString().slice(0, 21));
const weekdays: RoutineSchedule = { kind: 'weekdays', time: '09:00' };

describe('routines: cron dialect', () => {
  it('accepts *, */N, N, A-B, A-B/N and comma lists; day of week 7 is Sunday', () => {
    const spec = parseCron('0,30 9-17/4 * 1-12 1-5,7');
    expect('error' in spec).toBe(false);
    if ('error' in spec) return;
    expect(spec.minute.flatMap((on, i) => (on ? [i] : []))).toEqual([0, 30]);
    expect(spec.hour.flatMap((on, i) => (on ? [i] : []))).toEqual([9, 13, 17]);
    expect(spec.dow).toEqual([true, true, true, true, true, true, false]);
    expect(spec.domAll).toBe(true);
    expect(spec.dowAll).toBe(false);
  });

  it('rejects what the CLI rejects: wrong field count, names, N/S, out-of-range values, a date that never comes', () => {
    for (const bad of ['* * * *', '* * * * * *', '0 9 * * MON', '5/15 * * * *', '60 * * * *', '0 24 * * *', '0 9 0 * *', '0 9 * 13 *', '0 9 * * 8', 'L * * * *', '0 0 31 2 *', '']) {
      expect(parseCron(bad), bad).toHaveProperty('error');
    }
  });

  it('next and latest slots step in local time; both day fields restricted means either matches', () => {
    expect(show(nextRunAfter(weekdays, at(9, 17, 9, 0)))).toBe(show(at(9, 18, 9, 0)));        // Thu 09:00 → Fri 09:00
    expect(show(nextRunAfter(weekdays, at(9, 18, 10, 0)))).toBe(show(at(9, 21, 9, 0)));       // Fri → Mon
    expect(show(nextRunAfter({ kind: 'hourly', minute: 15 }, at(9, 17, 23, 30)))).toBe(show(at(9, 18, 0, 15)));
    expect(show(nextRunAfter({ kind: 'cron', expression: '0 0 1 * *' }, at(12, 31, 12)))).toBe(show(new Date(2027, 0, 1).getTime()));   // across the year end
    // "0 9 13 * 5": the 13th OR any Friday (vixie-cron)
    const either: RoutineSchedule = { kind: 'cron', expression: '0 9 13 * 5' };
    expect(show(nextRunAfter(either, at(9, 17, 12)))).toBe(show(at(9, 18, 9)));             // Fri 18th
    expect(show(nextRunAfter(either, at(10, 9, 12)))).toBe(show(at(10, 13, 9)));            // Tue 13th before Fri 16th
    expect(show(latestSlotAtOrBefore(weekdays, at(9, 20, 12)))).toBe(show(at(9, 18, 9)));   // Sun → Fri 09:00
    expect(show(latestSlotAtOrBefore(weekdays, at(9, 17, 9, 0, 30)))).toBe(show(at(9, 17, 9)));
    expect(show(latestSlotAtOrBefore({ kind: 'cron', expression: '0 0 1 3 *' }, at(9, 17)))).toBe(show(at(3, 1)));
    expect(nextRunAfter({ kind: 'manual' }, at(9, 17))).toBeUndefined();
  });

  it('presets are crons; malformed presets say what is wrong', () => {
    expect(scheduleCron({ kind: 'hourly', minute: 5 })).toBe('5 * * * *');
    expect(scheduleCron({ kind: 'daily', time: '18:30' })).toBe('30 18 * * *');
    expect(scheduleCron(weekdays)).toBe('0 9 * * 1-5');
    expect(scheduleCron({ kind: 'weekly', time: '07:05', weekday: 1 })).toBe('5 7 * * 1');
    expect(scheduleCron({ kind: 'manual' })).toBeUndefined();
    expect(scheduleError({ kind: 'daily', time: '25:00' })).toBe('Pick a time (HH:MM)');
    expect(scheduleError({ kind: 'hourly', minute: 75 })).toBe('Pick a minute from 0 to 59');
    expect(scheduleError({ kind: 'cron', expression: '0 9 * * MON' })).toMatch(/isn't valid in the day of week field/);
    expect(scheduleError(weekdays)).toBeUndefined();
  });
});

describe('routines: due decision', () => {
  const routine = (o: { createdAt: number; lastSlotAt?: number; enabled?: boolean; schedule?: RoutineSchedule }) =>
    ({ schedule: weekdays, enabled: true, ...o });

  it('waits until a slot comes, runs it on time, then waits for the next one', () => {
    const r = routine({ createdAt: at(9, 16, 12) });
    expect(dueDecision(r, at(9, 17, 8, 59))).toEqual({ kind: 'wait' });
    expect(dueDecision(r, at(9, 17, 9, 0, 40))).toEqual({ kind: 'run', slot: at(9, 17, 9), trigger: 'schedule' });
    expect(dueDecision({ ...r, lastSlotAt: at(9, 17, 9) }, at(9, 17, 9, 1))).toEqual({ kind: 'wait' });
  });

  it('a routine created just after a slot waits for the next one', () => {
    expect(dueDecision(routine({ createdAt: at(9, 17, 9, 0, 30) }), at(9, 17, 9, 1))).toEqual({ kind: 'wait' });
  });

  it('missed slots (app closed or asleep) run ONCE, for the latest one; older than 7 days is dropped', () => {
    const r = routine({ createdAt: at(9, 1), lastSlotAt: at(9, 14, 9) });
    expect(dueDecision(r, at(9, 17, 15))).toEqual({ kind: 'run', slot: at(9, 17, 9), trigger: 'catchup' });
    const monthly = routine({ createdAt: at(1, 1), lastSlotAt: at(7, 1), schedule: { kind: 'cron', expression: '0 9 1 * *' } });
    const now = at(9, 1, 9) + CATCH_UP_WINDOW_MS + 60_000;   // the Sept 1st slot is just over 7 days old
    expect(dueDecision(monthly, now)).toEqual({ kind: 'drop', slot: at(9, 1, 9) });
  });

  it('paused and manual routines never come due', () => {
    expect(dueDecision(routine({ createdAt: at(9, 1), enabled: false }), at(9, 17, 9))).toEqual({ kind: 'wait' });
    expect(dueDecision(routine({ createdAt: at(9, 1), schedule: { kind: 'manual' } }), at(9, 17, 9))).toEqual({ kind: 'wait' });
  });
});

describe('routines: wording', () => {
  it('describes schedules like Claude Code', () => {
    expect(formatTimeOfDay('09:00')).toBe('9:00 AM');
    expect(formatTimeOfDay('00:05')).toBe('12:05 AM');
    expect(formatTimeOfDay('18:30')).toBe('6:30 PM');
    expect(describeSchedule({ kind: 'manual' })).toBe('Manual');
    expect(describeSchedule({ kind: 'hourly', minute: 0 })).toBe('Every hour');
    expect(describeSchedule({ kind: 'hourly', minute: 15 })).toBe('Every hour at :15');
    expect(describeSchedule({ kind: 'daily', time: '09:00' })).toBe('Every day at 9:00 AM');
    expect(describeSchedule(weekdays)).toBe('Weekdays at 9:00 AM');
    expect(describeSchedule({ kind: 'weekly', time: '17:00', weekday: 1 })).toBe('Every Monday at 5:00 PM');
    // A cron reads as CLI 2.1.273 words it (TF 5.11); other shapes keep the expression.
    const cron = (expression: string) => describeSchedule({ kind: 'cron', expression });
    expect(cron('* * * * *')).toBe('Every minute');
    expect(cron('*/1 * * * *')).toBe('Every minute');
    expect(cron('*/30 * * * *')).toBe('Every 30 minutes');
    expect(cron('0 * * * *')).toBe('Every hour');
    expect(cron('7 * * * *')).toBe('Every hour at :07');
    expect(cron('0 */1 * * *')).toBe('Every hour');
    expect(cron('0 */2 * * *')).toBe('Every 2 hours');
    expect(cron('30 */2 * * *')).toBe('Every 2 hours at :30');
    expect(cron('0 9 * * *')).toBe('Every day at 9:00 AM');
    expect(cron('05 007 * * *')).toBe('Every day at 7:05 AM');
    expect(cron(' 0 9 * * 1-5 ')).toBe('Weekdays at 9:00 AM');
    expect(cron('30 17 * * 5')).toBe('Every Friday at 5:30 PM');
    expect(cron('0 9 * * 7')).toBe('Every Sunday at 9:00 AM');
    expect(cron('0 9 1 * *')).toBe('Cron 0 9 1 * *');
    expect(cron('0 9 * * 1,3')).toBe('Cron 0 9 * * 1,3');
    expect(cron('*/15 9-17 * * 1-5')).toBe('Cron */15 9-17 * * 1-5');
  });
});
