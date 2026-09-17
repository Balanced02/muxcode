// Model names from the accounts' CLI initialize lists (lib/models.ts): labels, the checked entry, per-account availability.
import { describe, expect, it } from 'vitest';
import { findModelOption, modelAvailableOn, modelLabel, modelOptionName, selectedModelValue } from '../../../../src/renderer/src/lib/models';
import { createMockData } from '../../../../src/renderer/src/mock/data';

const data = createMockData(Date.UTC(2026, 8, 16, 12));
const lineup = data.models;
const team = data.accounts.find((a) => a.alias === 'claude-work')!;

describe('lib/models', () => {
  it('the mock carries the CLI 2.1.273 initialize lineup; the Team account has no Fable', () => {
    expect(lineup.map((m) => [m.value, m.displayName])).toEqual([
      ['default', 'Default (recommended)'], ['opus[1m]', 'Opus (1M context)'], ['claude-fable-5-1[1m]', 'Fable'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'],
    ]);
    expect(team.models!.map((m) => m.value)).toEqual(['default', 'opus[1m]', 'sonnet', 'haiku']);
  });

  it('finds options by value, then by family and context suffix (system/init ids)', () => {
    expect(findModelOption(lineup, 'sonnet')?.value).toBe('sonnet');
    expect(findModelOption(lineup, 'claude-opus-5[1m]')?.value).toBe('opus[1m]');
    expect(findModelOption(lineup, 'claude-opus-5')?.value).toBe('opus[1m]');           // only one opus entry
    expect(findModelOption(lineup, 'claude-fable-5-1')?.value).toBe('claude-fable-5-1[1m]');
    expect(findModelOption(lineup, 'claude-haiku-4-5-20251001')?.value).toBe('haiku');
    expect(findModelOption(lineup, 'nova-2')).toBeUndefined();
    expect(findModelOption([], 'sonnet')).toBeUndefined();
  });

  it('labels: the chosen model name, "Default" for the plan default, else the raw id', () => {
    expect(modelOptionName(lineup[0]!)).toBe('Default');
    expect(modelOptionName({ value: 'x-model' })).toBe('x-model');
    expect(modelLabel('opus[1m]', 'claude-opus-5[1m]', lineup)).toBe('Opus (1M context)');
    expect(modelLabel('claude-fable-5-1[1m]', undefined, lineup)).toBe('Fable');
    expect(modelLabel(undefined, 'claude-sonnet-5', lineup)).toBe('Default');
    expect(modelLabel(undefined, 'claude-sonnet-5', [])).toBe('claude-sonnet-5');
    expect(modelLabel('custom-model', undefined, lineup)).toBe('custom-model');
    expect(modelLabel(undefined, undefined, undefined)).toBe('Default');
    expect(selectedModelValue(undefined, lineup)).toBe('default');
    expect(selectedModelValue('opus[1m]', lineup)).toBe('opus[1m]');
    expect(selectedModelValue(undefined, [])).toBeUndefined();
  });

  it('a chosen id the list lacks ("Use a specific model…") is shown and checked as itself, never as a same-family entry', () => {
    expect(modelLabel('claude-opus-4-8', 'claude-opus-4-8', lineup)).toBe('claude-opus-4-8');   // not "Opus (1M context)" (Opus 5)
    expect(selectedModelValue('claude-opus-4-8', lineup)).toBe('claude-opus-4-8');             // no lineup entry is checked
    const withLegacy = [...lineup, { value: 'claude-opus-4-8', displayName: 'Opus 4.8' }];
    expect(modelLabel('claude-opus-4-8', undefined, withLegacy)).toBe('Opus 4.8');
    // With nothing chosen, a system/init id still maps to its family entry.
    expect(modelLabel(undefined, 'claude-opus-5[1m]', [lineup[1]!])).toBe('Opus (1M context)');
  });

  it('availability per account: false only when the account lists models and lacks the family', () => {
    expect(modelAvailableOn(team, 'claude-fable-5-1[1m]')).toBe(false);
    expect(modelAvailableOn(team, 'claude-opus-5[1m]')).toBe(true);
    expect(modelAvailableOn({ models: [] }, 'claude-fable-5-1[1m]')).toBeNull();
    expect(modelAvailableOn(team, undefined)).toBeNull();
  });
});
