// Effort choices (docs/ARCHITECTURE.md §2 EffortLevel, §5.8; DESIGN §6.1): the effort dragger offers Default and the levels; Ultracode is
// a separate switch that runs at any level. 'ultracode' survives only as the value `/effort ultracode` and the palette take — xhigh with
// ultracode on — and is never an effort level on the wire. These cover what a pick changes (effortChoiceState).
import { describe, expect, it } from 'vitest';
import {
  EFFORT_LEVELS, ULTRACODE_CHOICE, ULTRACODE_DESCRIPTION, ULTRACODE_LABEL, effortChoiceDescription, effortChoiceLabel, effortChoiceState,
  effortDescription, effortLabel, isUltracodeChoice, type EffortChoice,
} from '@shared/effort';

describe('isUltracodeChoice', () => {
  it('is true only for the ultracode choice', () => {
    expect(isUltracodeChoice(ULTRACODE_CHOICE)).toBe(true);
    expect(isUltracodeChoice('ultracode')).toBe(true);
    for (const level of EFFORT_LEVELS) expect(isUltracodeChoice(level)).toBe(false);
    expect(isUltracodeChoice(null)).toBe(false);
    expect(isUltracodeChoice(undefined)).toBe(false);
    expect(isUltracodeChoice(true)).toBe(false);
  });

  it("keeps ultracode out of the CLI's levels", () => {
    // The control offers it, but EFFORT_LEVELS (what `--effort` / apply_flag_settings accept) must not gain it.
    expect((EFFORT_LEVELS as readonly string[]).includes(ULTRACODE_CHOICE)).toBe(false);
  });
});

describe('effortChoiceLabel / effortChoiceDescription', () => {
  it('names every choice of the control', () => {
    expect(EFFORT_LEVELS.map(effortChoiceLabel)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max']);
    expect(effortChoiceLabel(null)).toBe('Default');
    expect(effortChoiceLabel(ULTRACODE_CHOICE)).toBe('Ultracode');
  });

  it('keeps the level labels and descriptions the CLI-facing helpers give', () => {
    for (const level of EFFORT_LEVELS) {
      expect(effortChoiceLabel(level)).toBe(effortLabel(level));
      expect(effortChoiceDescription(level)).toBe(effortDescription(level));
    }
  });

  it('names no level "the default": each model has its own (CLI 2.1.284: Medium for Opus 5.5 and Sonnet 5.5, High for Fable, TF 5.6)', () => {
    for (const level of EFFORT_LEVELS) expect(effortDescription(level)).not.toMatch(/default/i);
    expect(effortDescription('high')).toBe('Deep reasoning for complex work');
  });

  it('describes ultracode as xhigh plus orchestration, and Default as the model default', () => {
    expect(effortChoiceDescription(ULTRACODE_CHOICE)).toBe('Extra high effort with ultracode on');
    expect(ULTRACODE_LABEL).toBe('Ultracode');
    expect(ULTRACODE_DESCRIPTION).toBe('Workflow orchestration at any effort level');
    expect(effortChoiceDescription(null)).toBe("Use the model's default effort");
  });
});

describe('effortChoiceState: what a pick stores', () => {
  it('sets xhigh + ultracode for the ultracode choice only (as the CLI\'s own /effort ultracode, TF 5.10)', () => {
    expect(effortChoiceState(ULTRACODE_CHOICE)).toEqual({ effort: 'xhigh', ultracode: true });
  });

  it('sets a level and leaves ultracode untouched (the key is absent, not false)', () => {
    for (const level of EFFORT_LEVELS) {
      const state = effortChoiceState(level);
      expect(state).toEqual({ effort: level });
      expect('ultracode' in state).toBe(false);
    }
  });

  it('sets Default as no level and leaves ultracode untouched', () => {
    expect(effortChoiceState(null)).toEqual({ effort: null });
  });

  it('never yields an effort the CLI does not know', () => {
    const choices: EffortChoice[] = [null, ...EFFORT_LEVELS, ULTRACODE_CHOICE];
    for (const c of choices) {
      const { effort } = effortChoiceState(c);
      expect(effort === null || (EFFORT_LEVELS as readonly string[]).includes(effort)).toBe(true);
    }
  });
});
