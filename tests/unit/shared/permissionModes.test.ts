import { describe, expect, it } from 'vitest';
import type { PermissionMode } from '@shared/models';
import {
  ALL_MODES,
  CYCLE_ORDER,
  DEFAULT_MODES,
  MODE_META,
  availableCycleModes,
  isDefaultableMode,
  isPermissionMode,
  modeLabel,
  nextMode,
} from '@shared/permissionModes';

const ALL: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'];

describe('mode constants', () => {
  it('ALL_MODES is exactly the six modes', () => {
    expect([...ALL_MODES].sort()).toEqual([...ALL].sort());
    expect(ALL_MODES).toHaveLength(6);
  });

  it('CYCLE_ORDER mirrors the TUI qXe order and excludes dontAsk', () => {
    expect(CYCLE_ORDER).toEqual(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto']);
    expect(CYCLE_ORDER).not.toContain('dontAsk');
  });

  it('DEFAULT_MODES are the defaultable modes only (no bypass/dontAsk)', () => {
    expect(DEFAULT_MODES).toEqual(['default', 'acceptEdits', 'plan', 'auto']);
    expect(DEFAULT_MODES).not.toContain('bypassPermissions');
    expect(DEFAULT_MODES).not.toContain('dontAsk');
  });
});

describe('MODE_META', () => {
  it('has a complete, well-formed entry for every mode', () => {
    for (const m of ALL_MODES) {
      const meta = MODE_META[m];
      expect(meta, m).toBeDefined();
      expect(typeof meta.title).toBe('string');
      expect(meta.title.length).toBeGreaterThan(0);
      expect(meta.short.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(0);
      expect(meta.icon.length).toBeGreaterThan(0);
      expect(['low', 'medium', 'high']).toContain(meta.risk);
    }
  });

  it('uses the contracted titles', () => {
    expect(MODE_META.default.title).toBe('Ask');
    expect(MODE_META.acceptEdits.title).toBe('Accept edits');
    expect(MODE_META.plan.title).toBe('Plan');
    expect(MODE_META.auto.title).toBe('Auto');
    expect(MODE_META.bypassPermissions.title).toBe('Bypass');
    expect(MODE_META.dontAsk.title).toBe("Don't ask");
  });

  it('maps risk: default/plan low, acceptEdits medium, auto/bypass/dontAsk high', () => {
    expect(MODE_META.default.risk).toBe('low');
    expect(MODE_META.plan.risk).toBe('low');
    expect(MODE_META.acceptEdits.risk).toBe('medium');
    expect(MODE_META.auto.risk).toBe('high');
    expect(MODE_META.bypassPermissions.risk).toBe('high');
    expect(MODE_META.dontAsk.risk).toBe('high');
  });

  it('gives bypass the shield-off icon', () => {
    expect(MODE_META.bypassPermissions.icon).toBe('shield-off');
  });

  it('modeLabel returns the title', () => {
    for (const m of ALL_MODES) expect(modeLabel(m)).toBe(MODE_META[m].title);
  });
});

describe('availableCycleModes', () => {
  it('drops bypass unless allowed and keeps auto by default', () => {
    expect(availableCycleModes({ allowBypass: false })).toEqual(['default', 'acceptEdits', 'plan', 'auto']);
  });

  it('includes bypass right after plan when allowed', () => {
    expect(availableCycleModes({ allowBypass: true })).toEqual([
      'default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto',
    ]);
  });

  it('drops auto only when autoAvailable === false', () => {
    expect(availableCycleModes({ allowBypass: false, autoAvailable: false })).toEqual(['default', 'acceptEdits', 'plan']);
    expect(availableCycleModes({ allowBypass: true, autoAvailable: false })).toEqual([
      'default', 'acceptEdits', 'plan', 'bypassPermissions',
    ]);
    // undefined and true both keep auto
    expect(availableCycleModes({ allowBypass: false, autoAvailable: true })).toContain('auto');
    expect(availableCycleModes({ allowBypass: false })).toContain('auto');
  });

  it('never contains dontAsk', () => {
    expect(availableCycleModes({ allowBypass: true, autoAvailable: true })).not.toContain('dontAsk');
  });
});

describe('nextMode', () => {
  it('wraps through the full cycle when bypass and auto are available', () => {
    const a = { allowBypass: true, autoAvailable: true };
    expect(nextMode('default', a)).toBe('acceptEdits');
    expect(nextMode('acceptEdits', a)).toBe('plan');
    expect(nextMode('plan', a)).toBe('bypassPermissions');
    expect(nextMode('bypassPermissions', a)).toBe('auto');
    expect(nextMode('auto', a)).toBe('default'); // wrap
  });

  it('skips bypass when not allowed', () => {
    const a = { allowBypass: false, autoAvailable: true };
    expect(nextMode('plan', a)).toBe('auto');
    expect(nextMode('auto', a)).toBe('default');
  });

  it('collapses to the base cycle when neither bypass nor auto is available', () => {
    const a = { allowBypass: false, autoAvailable: false };
    expect(nextMode('default', a)).toBe('acceptEdits');
    expect(nextMode('acceptEdits', a)).toBe('plan');
    expect(nextMode('plan', a)).toBe('default'); // wrap, no bypass/auto
  });

  it('from a menu-only current (dontAsk) goes to the first available mode', () => {
    expect(nextMode('dontAsk', { allowBypass: false })).toBe('default');
    expect(nextMode('dontAsk', { allowBypass: true, autoAvailable: true })).toBe('default');
  });

  it('from a current filtered out of the cycle goes to the first available mode', () => {
    // current is a cycle mode, but unavailable under these settings
    expect(nextMode('bypassPermissions', { allowBypass: false })).toBe('default');
    expect(nextMode('auto', { allowBypass: false, autoAvailable: false })).toBe('default');
  });
});

describe('isPermissionMode', () => {
  it('accepts every real mode', () => {
    for (const m of ALL) expect(isPermissionMode(m)).toBe(true);
  });

  it('rejects the CLI alias and junk', () => {
    expect(isPermissionMode('manual')).toBe(false); // an accepted CLI alias, but not a PermissionMode value
    expect(isPermissionMode('Default')).toBe(false);
    expect(isPermissionMode('')).toBe(false);
    expect(isPermissionMode(null)).toBe(false);
    expect(isPermissionMode(undefined)).toBe(false);
    expect(isPermissionMode(1)).toBe(false);
    expect(isPermissionMode({})).toBe(false);
  });
});

describe('isDefaultableMode', () => {
  it('accepts default|acceptEdits|plan|auto', () => {
    for (const m of DEFAULT_MODES) expect(isDefaultableMode(m)).toBe(true);
  });

  it('rejects bypass, dontAsk and junk', () => {
    expect(isDefaultableMode('bypassPermissions')).toBe(false);
    expect(isDefaultableMode('dontAsk')).toBe(false);
    expect(isDefaultableMode('manual')).toBe(false);
    expect(isDefaultableMode(null)).toBe(false);
  });
});
