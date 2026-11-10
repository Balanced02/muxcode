// Model names from the accounts' CLI initialize lists (lib/models.ts over @shared/modelNames): labels, the checked entry, per-account
// availability.
import { describe, expect, it } from 'vitest';
import {
  findModelOption, listedModelValue, modelAvailableOn, modelLabel, modelOptionName, selectedModelValue,
} from '../../../../src/renderer/src/lib/models';
import { createMockData } from '../../../../src/renderer/src/mock/data';

const data = createMockData(Date.UTC(2026, 8, 16, 12));
const lineup = data.models;
const team = data.accounts.find((a) => a.alias === 'claude-work')!;

describe('lib/models', () => {
  it("the mock carries the fake CLI's lineup, 2.1.321's (`fable` runs Fable 5.2), each row naming the id it runs; the Team account has no Fable", () => {
    expect(lineup.map((m) => [m.value, m.displayName, m.resolvedModel])).toEqual([
      ['default', 'Default (recommended)', 'claude-opus-5-5'], ['opus', 'Opus', 'claude-opus-5-5'],
      ['fable', 'Fable', 'claude-fable-5-2'], ['sonnet', 'Sonnet', 'claude-sonnet-5-5'],
      ['haiku', 'Haiku', 'claude-haiku-5-5'],
    ]);
    // Sonnet 5.5 arrives as content on the `sonnet` row (TF 5.6): its version is in the description, and it takes every level.
    expect(lineup.find((m) => m.value === 'sonnet')).toMatchObject({
      description: 'Sonnet 5.5 · Efficient for routine tasks', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    // Haiku 5.5 (2.1.312) takes every level too; Haiku 4.5, which took none, is no longer listed.
    expect(lineup.find((m) => m.value === 'haiku')?.supportedEffortLevels).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(team.models!.map((m) => m.value)).toEqual(['default', 'opus', 'sonnet', 'haiku']);
  });

  it('finds options by value, then by the id a row runs, then by family and context suffix (system/init ids)', () => {
    expect(findModelOption(lineup, 'sonnet')?.value).toBe('sonnet');
    expect(findModelOption(lineup, 'claude-sonnet-5-5')?.value).toBe('sonnet');
    expect(findModelOption(lineup, 'claude-opus-5-5')?.value).toBe('opus');               // never the plan default's row
    expect(findModelOption(lineup, 'claude-opus-5-5[1m]')?.value).toBe('opus');           // only one opus entry
    // 2.1.321's `fable` is found by the id it runs, Fable 5.2, and a stored Fable 5.1 id (2.1.284's row) by family: it still runs 5.1.
    expect(findModelOption(lineup, 'claude-fable-5-2')?.value).toBe('fable');
    expect(findModelOption(lineup, 'claude-fable-5-1')?.value).toBe('fable');
    expect(findModelOption(lineup, 'claude-haiku-4-5-20251001')?.value).toBe('haiku');
    expect(findModelOption(lineup, 'nova-2')).toBeUndefined();
    expect(findModelOption([], 'sonnet')).toBeUndefined();
  });

  it("a running id finds the row that says it runs it, even where the family's first row is another model", () => {
    // A list that also offers the previous Sonnet by id (the CLI's "Sonnet 5 · Previous Sonnet version" row) ahead of the alias.
    const rows = [
      { value: 'claude-sonnet-5', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet 5' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
      { value: 'opus[1m]', resolvedModel: 'claude-opus-5-5[1m]', displayName: 'Opus (1M context)' },
    ];
    expect(findModelOption(rows, 'claude-sonnet-5-5')?.value).toBe('sonnet');           // by family alone: 'claude-sonnet-5'
    expect(findModelOption(rows, 'claude-sonnet-5')?.value).toBe('claude-sonnet-5');
    expect(findModelOption(rows, 'claude-opus-5-5[1m]')?.value).toBe('opus[1m]');
    expect(modelLabel(undefined, 'claude-sonnet-5-5', rows)).toBe('Sonnet');
  });

  it("on a 2.1.284 subscriber's lineup Fable's row is claude-fable-5-1, and a conversation stored on 2.1.280's [1m] row is on it", () => {
    // The 12 rows both real accounts listed on 2026-09-30 (TF 5.6), values and resolvedModel: no `[1m]` row, and Fable 5.1 ahead of Fable 5.
    const older = ['claude-sonnet-5', 'claude-opus-5', 'claude-fable-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-sonnet-4-6'];
    const rows = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
      { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
      { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku' },
      ...older.map((id) => ({ value: id, resolvedModel: id, displayName: id })),
    ];
    expect(findModelOption(rows, 'claude-fable-5-1')?.value).toBe('claude-fable-5-1');
    expect(findModelOption(rows, 'claude-fable-5')?.value).toBe('claude-fable-5');
    expect(findModelOption(rows, 'claude-fable-5-1[1m]')?.value).toBe('claude-fable-5-1');
    expect(listedModelValue(rows, 'claude-fable-5-1[1m]')).toBe('claude-fable-5-1');
    expect(selectedModelValue('claude-fable-5-1[1m]', rows)).toBe('claude-fable-5-1');
    expect(modelLabel('claude-fable-5-1[1m]', undefined, rows)).toBe('Fable');
    expect(modelAvailableOn({ models: rows }, 'claude-fable-5-1[1m]')).toBe(true);
  });

  it("2.1.292 lists Fable as `fable` (resolvedModel claude-fable-5-1, signed out): conversations stored on 2.1.284's and 2.1.280's rows find it", () => {
    const rows = [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus' },
      { value: 'fable', resolvedModel: 'claude-fable-5-1', displayName: 'Fable' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet' },
      { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku' },
    ];
    // By the id the row runs (2.1.284's value, and a system/init id), by family for 2.1.280's [1m] value, and the alias itself.
    for (const stored of ['claude-fable-5-1', 'claude-fable-5-1[1m]', 'fable']) {
      expect(findModelOption(rows, stored)?.value, stored).toBe('fable');
      expect(modelAvailableOn({ models: rows }, stored), stored).toBe(true);
    }
    expect(modelLabel('fable', 'claude-fable-5-1', rows)).toBe('Fable');
    expect(selectedModelValue('fable', rows)).toBe('fable');
  });

  it('labels: the chosen model name, "Default" for the plan default, else the raw id', () => {
    expect(modelOptionName(lineup[0]!)).toBe('Default');
    expect(modelOptionName({ value: 'x-model' })).toBe('x-model');
    expect(modelLabel('opus', 'claude-opus-5-5', lineup)).toBe('Opus');
    expect(modelLabel('sonnet', 'claude-sonnet-5-5', lineup)).toBe('Sonnet');
    expect(modelLabel('fable', 'claude-fable-5-2', lineup)).toBe('Fable');
    // A stored Fable 5.1 pick is no row of 2.1.321's lineup (a probe's catalog): it is named by the id it still runs, like any id the list
    // lacks (TF 5.6). A session on it lists a "Fable 5.1" row of its own beside `fable`, which then names it once that list is the catalog.
    expect(modelLabel('claude-fable-5-1[1m]', undefined, lineup)).toBe('claude-fable-5-1[1m]');
    const withSessionRow = [...lineup.slice(0, 3), { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable 5.1' }, ...lineup.slice(3)];
    expect(modelLabel('claude-fable-5-1', 'claude-fable-5-1', withSessionRow)).toBe('Fable 5.1');
    expect(modelLabel('fable', 'claude-fable-5-2', withSessionRow)).toBe('Fable');
    expect(modelLabel(undefined, 'claude-opus-5-5', lineup)).toBe('Default');
    expect(modelLabel(undefined, 'claude-sonnet-5-5', [])).toBe('claude-sonnet-5-5');
    expect(modelLabel('custom-model', undefined, lineup)).toBe('custom-model');
    expect(modelLabel(undefined, undefined, undefined)).toBe('Default');
    expect(selectedModelValue(undefined, lineup)).toBe('default');
    expect(selectedModelValue('opus', lineup)).toBe('opus');
    expect(selectedModelValue(undefined, [])).toBeUndefined();
  });

  it('a stored opus[1m] names and checks the `opus` row CLI 2.1.283 renamed it to, only when the list lacks opus[1m] itself', () => {
    expect(listedModelValue(lineup, 'opus[1m]')).toBe('opus');
    expect(modelLabel('opus[1m]', 'claude-opus-5-5[1m]', lineup)).toBe('Opus');
    expect(selectedModelValue('opus[1m]', lineup)).toBe('opus');
    // An account that lists both (a subscriber with usage credits may, TF 5.6) keeps them apart.
    const both = [...lineup, { value: 'opus[1m]', displayName: 'Opus (1M context)' }];
    expect(listedModelValue(both, 'opus[1m]')).toBe('opus[1m]');
    expect(modelLabel('opus[1m]', undefined, both)).toBe('Opus (1M context)');
    // Nothing else is renamed: an id without the suffix, or whose base is not listed, stays as it is.
    expect(listedModelValue(lineup, 'claude-opus-4-8[1m]')).toBe('claude-opus-4-8[1m]');
    expect(listedModelValue(lineup, 'claude-sonnet-5')).toBe('claude-sonnet-5');
    expect(listedModelValue(undefined, 'opus[1m]')).toBe('opus[1m]');
  });

  it('a chosen id the list lacks ("Use a specific model…") is shown and checked as itself, never as a same-family entry', () => {
    expect(modelLabel('claude-opus-4-8', 'claude-opus-4-8', lineup)).toBe('claude-opus-4-8');   // not "Opus" (Opus 5.5)
    expect(modelLabel('claude-sonnet-5', 'claude-sonnet-5', lineup)).toBe('claude-sonnet-5');   // not "Sonnet" (Sonnet 5.5 on 2.1.284)
    expect(selectedModelValue('claude-opus-4-8', lineup)).toBe('claude-opus-4-8');             // no lineup entry is checked
    const withLegacy = [...lineup, { value: 'claude-opus-4-8', displayName: 'Opus 4.8' }];
    expect(modelLabel('claude-opus-4-8', undefined, withLegacy)).toBe('Opus 4.8');
    // With nothing chosen, a system/init id still maps to its row.
    expect(modelLabel(undefined, 'claude-opus-5-5', [lineup[1]!])).toBe('Opus');
  });

  it('availability per account: false only when the account lists models and lacks the family', () => {
    expect(modelAvailableOn(team, 'claude-fable-5-1[1m]')).toBe(false);
    expect(modelAvailableOn(team, 'claude-opus-5-5')).toBe(true);
    expect(modelAvailableOn(team, 'claude-sonnet-5-5')).toBe(true);
    expect(modelAvailableOn({ models: [] }, 'claude-fable-5-1[1m]')).toBeNull();
    expect(modelAvailableOn(team, undefined)).toBeNull();
  });
});
