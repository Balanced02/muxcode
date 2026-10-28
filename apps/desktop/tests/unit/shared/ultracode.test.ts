// supportsUltracode (docs/ARCHITECTURE.md §2; ULTRA_SPEC A1/A5): a model supports ultracode iff it supports xhigh effort —
// i.e. supportedLevels(model) includes 'xhigh'. Ultracode is workflow orchestration at any effort level (SDK Settings.ultracode, TF 5.10),
// but only on a model the CLI reports as able to (xhigh-capable), so a base or no-effort model (Haiku) cannot carry it and the switch is
// disabled for it.
import { describe, expect, it } from 'vitest';
import type { AccountModel, EffortLevel } from '@shared/models';
import { supportsUltracode } from '@shared/effort';

type ModelInfo = Pick<AccountModel, 'supportsEffort' | 'supportedEffortLevels'>;

describe('supportsUltracode', () => {
  it('is true for an xhigh-capable model', () => {
    expect(supportsUltracode({ supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] })).toBe(true);
  });

  it('is true for a model whose levels include xhigh alongside max', () => {
    const model: ModelInfo = { supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] };
    expect(supportsUltracode(model)).toBe(true);
  });

  it('is false for a base model without xhigh (only low/medium/high)', () => {
    expect(supportsUltracode({ supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] })).toBe(false);
  });

  it('is false for a no-effort model (Haiku: supportsEffort false)', () => {
    expect(supportsUltracode({ supportsEffort: false })).toBe(false);
    expect(supportsUltracode({ supportsEffort: false, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] })).toBe(false);
  });

  it('is false for an undefined model', () => {
    expect(supportsUltracode(undefined)).toBe(false);
  });

  it('is false when the model does not describe its levels (defaults to the base three, no xhigh)', () => {
    // No supportedEffortLevels and supportsEffort not false => supportedLevels returns ['low','medium','high'].
    expect(supportsUltracode({})).toBe(false);
    expect(supportsUltracode({ supportsEffort: true })).toBe(false);
  });

  it('is false when supportedEffortLevels lists max but omits xhigh (ultracode tracks xhigh specifically)', () => {
    const levels = ['low', 'medium', 'high', 'max'] as EffortLevel[];
    expect(supportsUltracode({ supportsEffort: true, supportedEffortLevels: levels })).toBe(false);
  });
});
