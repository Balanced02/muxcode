// Effort choices (docs/ARCHITECTURE.md §2 EffortLevel, §5.8; DESIGN §6.1): the effort control offers ultracode as one more choice
// beside the levels. 'ultracode' is a UI-side value — it is stored as the pair the app already carries (Conversation.effort +
// Conversation.ultracode) and is never an effort level on the wire — so these map both ways: what a pick stores (effortChoiceState)
// and what a stored pair shows as (effortChoiceOf, which only checks Ultracode on a model that can run it).
import { describe, expect, it } from 'vitest';
import type { EffortLevel } from '@shared/models';
import {
  EFFORT_LEVELS, ULTRACODE_CHOICE, effortChoiceDescription, effortChoiceLabel, effortChoiceOf, effortChoiceState, effortDescription,
  effortLabel, isUltracodeChoice, type EffortChoice,
} from '@shared/effort';

const ALL: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const BASE: readonly EffortLevel[] = ['low', 'medium', 'high'];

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
    expect(effortChoiceDescription(ULTRACODE_CHOICE)).toBe('Extra high effort with workflow orchestration');
    expect(effortChoiceDescription(null)).toBe("Use the model's default effort");
  });
});

describe('effortChoiceState: what a pick stores', () => {
  it('stores ultracode as xhigh + the flag (MuxCode runs ultracode at xhigh, §5.8 / TF 5.10)', () => {
    expect(effortChoiceState(ULTRACODE_CHOICE)).toEqual({ effort: 'xhigh', ultracode: true });
  });

  it('stores a level with ultracode off', () => {
    for (const level of EFFORT_LEVELS) expect(effortChoiceState(level)).toEqual({ effort: level, ultracode: false });
  });

  it('stores Default as no level with ultracode off', () => {
    expect(effortChoiceState(null)).toEqual({ effort: null, ultracode: false });
  });

  it('never yields an effort the CLI does not know', () => {
    const choices: EffortChoice[] = [null, ...EFFORT_LEVELS, ULTRACODE_CHOICE];
    for (const c of choices) {
      const { effort } = effortChoiceState(c);
      expect(effort === null || (EFFORT_LEVELS as readonly string[]).includes(effort)).toBe(true);
    }
  });
});

describe('effortChoiceOf: what a stored pair shows as', () => {
  it('shows Ultracode when it is on and the model accepts xhigh', () => {
    expect(effortChoiceOf({ effort: 'xhigh', ultracode: true, supported: ALL })).toBe(ULTRACODE_CHOICE);
    // Even when the stored level drifted from xhigh (an older session, or a level set elsewhere).
    expect(effortChoiceOf({ effort: 'high', ultracode: true, supported: ALL })).toBe(ULTRACODE_CHOICE);
    expect(effortChoiceOf({ effort: null, ultracode: true, supported: ALL })).toBe(ULTRACODE_CHOICE);
  });

  it('does NOT show Ultracode on an xhigh-incapable model: the effective level instead', () => {
    // A stored ultracode preference on a base model must not render as selected (the segment is disabled there).
    expect(effortChoiceOf({ effort: 'xhigh', ultracode: true, supported: BASE })).toBe('high');
    expect(effortChoiceOf({ effort: 'low', ultracode: true, supported: BASE })).toBe('low');
    expect(effortChoiceOf({ effort: null, ultracode: true, supported: BASE })).toBeNull();
    // A model with no effort setting at all (Haiku) shows Default.
    expect(effortChoiceOf({ effort: 'xhigh', ultracode: true, supported: [] })).toBeNull();
  });

  it('shows the effective level with ultracode off, clamping what the model lacks', () => {
    expect(effortChoiceOf({ effort: 'max', ultracode: false, supported: ALL })).toBe('max');
    expect(effortChoiceOf({ effort: 'max', ultracode: false, supported: BASE })).toBe('high');
    expect(effortChoiceOf({ effort: null, ultracode: false, supported: ALL })).toBeNull();
  });

  it('round-trips every choice on a model that accepts them all', () => {
    const choices: EffortChoice[] = [null, ...EFFORT_LEVELS, ULTRACODE_CHOICE];
    for (const c of choices) expect(effortChoiceOf({ ...effortChoiceState(c), supported: ALL })).toBe(c);
  });
});
