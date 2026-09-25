import { describe, expect, it } from 'vitest';
import type { UsageWindow } from '@shared/models';
import {
  formatAge, formatCompactUsage, formatDuration, formatPct, formatResetTime, formatResetsIn, formatResetsInWith, formatWindowReset, limitName,
  usageBand,
  type UsageFormatOptions,
} from '@shared/usage/format';

const UTC: UsageFormatOptions = { timeZone: 'UTC' };
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// 2026-09-16 is a Wednesday.
const at = (d: number, h: number, mi = 0, s = 0) => Date.UTC(2026, 8, d, h, mi, s);

describe('formatResetsIn (TF 4.6 UI text)', () => {
  it.each<[string, number | null, number, string]>([
    ['within 24 h', at(16, 15), at(16, 12, 47), 'resets in 2h 13m · 3:00 PM'],
    ['under an hour: minutes only', at(16, 15), at(16, 14, 15), 'resets in 45m · 3:00 PM'],
    ['whole hours', at(16, 15), at(16, 12), 'resets in 3h · 3:00 PM'],
    ['under a minute reads now (TF 7.3)', at(16, 15), at(16, 14, 59, 30), 'resets now'],
    ['exactly a minute', at(16, 15), at(16, 14, 59), 'resets in 1m · 3:00 PM'],
    ['59m 59s stays minutes only', at(16, 15), at(16, 14, 0, 1), 'resets in 59m · 3:00 PM'],
    ['exactly an hour', at(16, 15), at(16, 14), 'resets in 1h · 3:00 PM'],
    ['23h 59m', at(17, 11, 59), at(16, 12), 'resets in 23h 59m · Thu 11:59 AM'],
    ['tomorrow within 24 h gets a weekday', at(17, 15), at(16, 20), 'resets in 19h · Thu 3:00 PM'],
    ['24 h and more', at(17, 21), at(16, 12), 'resets Thu 9:00 PM'],
    ['exactly 24 h', at(17, 12), at(16, 12), 'resets Thu 12:00 PM'],
    ['23h 59m 59s is still under 24 h (minutes round down)', at(17, 11, 59, 59), at(16, 12), 'resets in 23h 59m · Thu 11:59 AM'],
    ['6 days ahead', at(22, 9), at(16, 12), 'resets Tue 9:00 AM'],
    ['a week ahead uses the date', at(23, 7), at(16, 8), 'resets Sep 23 7:00 AM'],
    ['null reset', null, at(16, 12), 'window not started'],
    ['past', at(16, 11, 59), at(16, 12), 'resets now'],
    ['now', at(16, 12), at(16, 12), 'resets now'],
    ['NaN', Number.NaN, at(16, 12), 'window not started'],
  ])('%s', (_name, resetsAt, now, text) => {
    expect(formatResetsInWith(resetsAt, now, UTC)).toBe(text);
  });

  it('uses the injected time zone and locale', () => {
    const reset = at(16, 15), now = at(16, 12, 47);
    expect(formatResetsInWith(reset, now, { timeZone: 'America/New_York' })).toBe('resets in 2h 13m · 11:00 AM');
    expect(formatResetsInWith(reset, now, { timeZone: 'Asia/Tokyo' })).toBe('resets in 2h 13m · Thu 12:00 AM');   // 00:00 JST next day
    expect(formatResetsInWith(reset, now, { timeZone: 'UTC', locale: 'de-DE' })).toBe('resets in 2h 13m · 15:00');
    expect(formatResetsInWith(at(18, 21), now, { timeZone: 'UTC', locale: 'en-GB' })).toBe('resets Fri 21:00');
  });

  it('falls back instead of throwing on a bad zone or locale', () => {
    expect(formatResetsInWith(at(16, 15), at(16, 12), { timeZone: 'Mars/Olympus_Mons' })).toMatch(/^resets in 3h · /);
    expect(formatResetsInWith(at(16, 15), at(16, 12), { locale: 'not a locale!!', timeZone: 'UTC' })).toBe('resets in 3h · 3:00 PM');
  });

  it('defaults to en-US in the local zone', () => {
    const noon = new Date(2026, 8, 16, 12, 0, 0).getTime();   // local noon: same local day in every zone
    expect(formatResetsIn(noon + 3 * HOUR, noon)).toBe('resets in 3h · 3:00 PM');
    expect(formatResetsIn(noon + 2 * DAY + 9 * HOUR, noon)).toBe('resets Fri 9:00 PM');
    expect(formatResetsIn(null, noon)).toBe('window not started');
  });
});

describe('formatResetTime', () => {
  it.each<[number, number, string]>([
    [at(16, 15, 45), at(16, 9), '3:45 PM'],
    [at(16, 0, 5), at(16, 23), '12:05 AM'],
    [at(17, 9), at(16, 23, 59), 'Thu 9:00 AM'],
    [at(22, 23, 59), at(16, 0), 'Tue 11:59 PM'],
    [at(23, 0), at(16, 0), 'Sep 23 12:00 AM'],
    [at(15, 21), at(16, 9), 'Sep 15 9:00 PM'],                  // an earlier day never reads as a weekday
    [Date.UTC(2027, 0, 2, 9), at(30, 9), 'Jan 2 9:00 AM'],
  ])('%i', (t, now, text) => {
    expect(formatResetTime(t, now, UTC)).toBe(text);
  });

  it('uses plain spaces (no U+202F before AM/PM)', () => {
    expect(formatResetTime(at(16, 15), at(16, 9), UTC)).not.toMatch(/[  ]/);
  });
});

describe('formatDuration', () => {
  it.each<[number, string]>([
    [0, '0m'], [-5, '0m'], [Number.NaN, '0m'], [1, '<1m'], [MIN - 1, '<1m'], [MIN, '1m'], [59 * MIN, '59m'], [HOUR - 1, '59m'], [60 * MIN, '1h'],
    [133 * MIN, '2h 13m'], [DAY - MIN, '23h 59m'], [DAY - 1, '23h 59m'], [DAY, '1d'], [2 * DAY + 4 * HOUR, '2d 4h'],
  ])('%i -> %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe('formatWindowReset', () => {
  const w = (usedPct: number | null, resetsAt: number | null): UsageWindow => ({ key: 'five_hour', label: 'Session', usedPct, resetsAt });
  it('"window not started" only for a 0 % window without a reset', () => {
    expect(formatWindowReset(w(0, null), at(16, 12), UTC)).toBe('window not started');
    expect(formatWindowReset(w(12, null), at(16, 12), UTC)).toBe('');
    expect(formatWindowReset(w(null, null), at(16, 12), UTC)).toBe('');
    expect(formatWindowReset(w(12, at(16, 15)), at(16, 12, 47), UTC)).toBe('resets in 2h 13m · 3:00 PM');
  });
});

describe('formatAge', () => {
  it.each<[number, string]>([
    [0, 'live'], [59_999, 'live'], [-5000, 'live'], [MIN, 'checked 1m ago'], [4.5 * MIN, 'checked 4m ago'], [59 * MIN + 59_999, 'checked 59m ago'],
    [HOUR, 'checked 1h ago'], [23.9 * HOUR, 'checked 23h ago'], [25 * HOUR, 'checked 1d ago'], [9 * DAY, 'checked 9d ago'],
    [Number.NaN, 'not checked'], [Infinity, 'not checked'], [-Infinity, 'not checked'],
  ])('%d -> %s', (ms, text) => {
    expect(formatAge(ms)).toBe(text);
  });
});

describe('usageBand (TF 7.4)', () => {
  it.each<[number | null, ReturnType<typeof usageBand>]>([
    [null, 'none'], [Number.NaN, 'none'], [0, 'ok'], [49.9, 'ok'], [50, 'warn'], [74.9, 'warn'], [75, 'high'], [89.9, 'high'],
    [90, 'critical'], [100, 'critical'], [107, 'critical'], [-1, 'ok'],
  ])('%s -> %s', (pct, band) => {
    expect(usageBand(pct)).toBe(band);
  });
});

describe('formatCompactUsage (DESIGN §6.2)', () => {
  const W = (key: UsageWindow['key'], usedPct: number | null, resetsAt: number | null = null): UsageWindow => ({ key, label: key, usedPct, resetsAt });

  it('renders session and weekly windows', () => {
    expect(formatCompactUsage([W('five_hour', 12), W('seven_day', 40)])).toBe('5h 12% · wk 40%');
    expect(formatCompactUsage([W('seven_day', 40), W('model:Fable', 23), W('five_hour', 12.4)])).toBe('5h 12% · wk 40%');
    expect(formatCompactUsage([W('five_hour', 3), W('seven_day', 70)])).toBe('5h 3% · wk 70%');
  });

  it('handles missing, unknown and over-limit windows', () => {
    expect(formatCompactUsage([W('seven_day', 46)])).toBe('wk 46%');
    expect(formatCompactUsage([W('five_hour', null), W('seven_day', 46)])).toBe('5h — · wk 46%');
    expect(formatCompactUsage([W('five_hour', 107), W('seven_day', 99.7)])).toBe('5h 100% · wk 99%');
    expect(formatCompactUsage([W('seven_day_opus', 50)])).toBe('');
    expect(formatCompactUsage([])).toBe('');
    expect(formatCompactUsage(undefined)).toBe('');
    expect(formatCompactUsage(null)).toBe('');
  });

  it('a window whose reset passed reads 0 % when now is given', () => {
    const now = at(16, 12);
    const windows = [W('five_hour', 100, now - 1), W('seven_day', 40, now + DAY)];
    expect(formatCompactUsage(windows, now)).toBe('5h 0% · wk 40%');
    expect(formatCompactUsage(windows)).toBe('5h 100% · wk 40%');
  });
});

describe('formatPct', () => {
  it.each<[number | null, string]>([[12, '12%'], [0, '0%'], [0.4, '0%'], [99.6, '99%'], [100, '100%'], [107, '100%'], [-3, '0%'], [null, '—'], [Number.NaN, '—']])(
    '%s -> %s', (pct, text) => {
      expect(formatPct(pct)).toBe(text);
    },
  );
});

describe('limitName (the availability banner and both inboxes)', () => {
  it('names the four windows, and says "Usage limit" for an unknown one or none', () => {
    expect(['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'].map((kind) => limitName({ kind } as never)))
      .toEqual(['Session limit', 'Weekly limit', 'Opus limit', 'Sonnet limit']);
    expect(limitName({ kind: 'overage' } as never)).toBe('Usage limit');
    expect(limitName(undefined)).toBe('Usage limit');
  });
});
