// The model chip and the Model sheet name and check a model the way the Mac's header pill and picker do (@shared/modelNames,
// docs/REMOTE.md §7, ARCHITECTURE §6 lib/models).
//
// A live session's system/init names the id its model runs today — `claude-sonnet-5-5` for the `sonnet` row on CLI 2.1.284 (TF 5.6) —
// which no row's value equals. The chip used to show that raw id, and the sheet checked no row at all.

import { describe, expect, it } from 'vitest';

import type { AccountModel } from '@shared/models';

import { modelChipLabel, modelSheetPick, modelSheetRows } from '@mobile/session/controls';

const effort: Pick<AccountModel, 'supportsEffort' | 'supportedEffortLevels'> = {
  supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
};
/** CLI 2.1.284's lineup (the fake CLI's and the desktop mock's): each row names the id it runs. */
const LINEUP: AccountModel[] = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', ...effort },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks', ...effort },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks', ...effort },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
];

describe('the model chip', () => {
  it('names a chosen alias by its row, not by the id the session runs', () => {
    expect(modelChipLabel({ models: LINEUP, chosen: 'sonnet', running: 'claude-sonnet-5-5' })).toBe('Sonnet');
  });

  it('with nothing chosen names the plan default, as the Mac does, whatever id it resolves to today', () => {
    expect(modelChipLabel({ models: LINEUP, running: 'claude-opus-5-5' })).toBe('Default');
  });

  it('names a stored opus[1m] by the `opus` row CLI 2.1.283 renamed it to', () => {
    expect(modelChipLabel({ models: LINEUP, chosen: 'opus[1m]', running: 'claude-opus-5-5[1m]' })).toBe('Opus');
  });

  it('shows an id typed into "a specific model" as typed, never as a same-family row', () => {
    expect(modelChipLabel({ models: LINEUP, chosen: 'claude-sonnet-5', running: 'claude-sonnet-5' })).toBe('claude-sonnet-5');
  });

  it('falls back to the running id, then to "Default", before the account has a list', () => {
    expect(modelChipLabel({ running: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5');
    expect(modelChipLabel({})).toBe('Default');
  });
});

describe('the Model sheet', () => {
  it("puts the id each row runs under it: 'Sonnet' is Sonnet 5.5, which neither its name nor its value says", () => {
    const rows = modelSheetRows(LINEUP);
    expect(rows.map((r) => [r.value, r.title, r.meta])).toEqual([
      ['default', 'Default (recommended)', 'claude-opus-5-5'],
      ['opus', 'Opus', 'claude-opus-5-5'],
      ['sonnet', 'Sonnet', 'claude-sonnet-5-5'],
      ['haiku', 'Haiku', 'claude-haiku-4-5-20251001'],
    ]);
    expect(rows[2]!.description).toBe('Sonnet 5.5 · Efficient for routine tasks');
  });

  it('shows the value, as before, for a CLI that names no resolved id (and nothing for the plan default)', () => {
    const rows = modelSheetRows([{ value: 'default', displayName: 'Default' }, { value: 'opus[1m]', displayName: 'Opus (1M context)' }]);
    expect(rows.map((r) => r.meta)).toEqual([undefined, 'opus[1m]']);
  });

  it('checks the chosen row, and the plan default when nothing is chosen — never the row whose value is the running id', () => {
    expect(modelSheetRows(LINEUP, 'sonnet').filter((r) => r.selected).map((r) => r.value)).toEqual(['sonnet']);
    expect(modelSheetRows(LINEUP).filter((r) => r.selected).map((r) => r.value)).toEqual(['default']);
    expect(modelSheetRows(LINEUP, 'opus[1m]').filter((r) => r.selected).map((r) => r.value)).toEqual(['opus']);
    expect(modelSheetRows(LINEUP, 'claude-sonnet-5').filter((r) => r.selected)).toEqual([]);
  });

  it('a press on the checked row picks nothing: a stored opus[1m] stays opus[1m] when its Opus row is tapped', () => {
    // The Mac's picker skips its checked row too. Sending `opus` would replace the stored string --model gets byte for byte, and
    // restart the model on a live process for nothing.
    const rows = modelSheetRows(LINEUP, 'opus[1m]');
    const picks = rows.map((r) => [r.value, modelSheetPick(r)]);
    expect(picks).toEqual([['default', 'default'], ['opus', null], ['sonnet', 'sonnet'], ['haiku', 'haiku']]);
    expect(modelSheetPick(modelSheetRows(LINEUP).find((r) => r.value === 'default')!)).toBeNull();   // nothing chosen: the plan default
  });
});
