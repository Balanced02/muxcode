// Onboarding progress in sessionStorage (state/setupStore.ts): what a renderer reload keeps, lenient parsing of what it finds, and
// storage failures never breaking the flow. Node environment with a fake Storage; placeholder data only.
import { describe, expect, it } from 'vitest';
import {
  importDefaults, ONBOARDING_STORAGE_KEY, parseOnboardingSnapshot, readOnboardingSnapshot, writeOnboardingSnapshot, type OnboardingSnapshot,
} from '../../../../src/renderer/src/state/setupStore';
import { candidate, scanResult } from './helpers';

const WORK = '/Users/alex/.claude-work';
const OPS = '/Users/alex/.claude-ops';
const scan = () => scanResult([candidate('<default>', 'claude'), candidate(WORK, 'claude-work'), candidate(OPS, 'claude-ops', { status: 'error' })]);

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}

const state = (o: Partial<Parameters<typeof writeOnboardingSnapshot>[0]> = {}): Parameters<typeof writeOnboardingSnapshot>[0] => ({
  step: 'import', scan: scan(), scanRevealed: true, drafts: importDefaults(scan()), edited: {}, advancedOpen: false, completed: false, ...o,
});

describe('onboarding snapshot', () => {
  it('round-trips the step, scan, drafts, edits and the reveal flag', () => {
    const storage = memoryStorage();
    const drafts = { ...importDefaults(scan()), [WORK]: { key: WORK, alias: 'claude-acme', import: false } };
    writeOnboardingSnapshot(state({ drafts, edited: { [WORK]: { alias: true, import: true } }, advancedOpen: true }), storage);
    const snap = readOnboardingSnapshot(storage)!;
    expect(snap).toMatchObject<Partial<OnboardingSnapshot>>({ version: 1, step: 'import', scanRevealed: true, advancedOpen: true });
    expect(snap.scan?.candidates.map((c) => c.key)).toEqual(['<default>', WORK, OPS]);
    expect(snap.drafts[WORK]).toEqual({ key: WORK, alias: 'claude-acme', import: false });
    expect(snap.edited).toEqual({ [WORK]: { alias: true, import: true } });
  });

  it('removes the entry at the start of the flow and once setup finished', () => {
    const storage = memoryStorage();
    writeOnboardingSnapshot(state(), storage);
    expect(storage.items.has(ONBOARDING_STORAGE_KEY)).toBe(true);
    writeOnboardingSnapshot(state({ completed: true }), storage);
    expect(storage.items.has(ONBOARDING_STORAGE_KEY)).toBe(false);
    writeOnboardingSnapshot(state({ step: 'connect' }), storage);
    writeOnboardingSnapshot(state({ step: 'discover', scan: undefined, drafts: {} }), storage);
    expect(storage.items.has(ONBOARDING_STORAGE_KEY)).toBe(false);
    // connect without a scan (sign in instead of a failed check) is still worth resuming
    writeOnboardingSnapshot(state({ step: 'connect', scan: undefined, drafts: {} }), storage);
    expect(readOnboardingSnapshot(storage)).toMatchObject({ step: 'connect', scan: undefined, drafts: {} });
  });

  it('ignores missing, corrupt and foreign entries', () => {
    for (const raw of [null, '', '{', 'null', '[]', '{"version":2,"step":"import"}', '{"version":1,"step":"home"}']) {
      expect(parseOnboardingSnapshot(raw)).toBeUndefined();
    }
  });

  it('falls back to the check when the import step has no usable scan, and repairs drafts', () => {
    expect(parseOnboardingSnapshot(JSON.stringify({ version: 1, step: 'import', scan: { candidates: 'x' } }))).toMatchObject({ step: 'discover', scan: undefined, scanRevealed: false });
    const snap = parseOnboardingSnapshot(JSON.stringify({
      version: 1, step: 'import', scan: scan(), scanRevealed: 'yes',
      drafts: {
        [WORK]: { key: WORK, alias: 42, import: 'on' },
        [OPS]: { key: OPS, alias: 'claude-ops', import: true },          // an error candidate can't be imported
        '/Users/alex/.claude-gone': { key: '/Users/alex/.claude-gone', alias: 'claude-gone', import: true },
      },
      edited: { [OPS]: { import: true, alias: 'x' }, '<default>': 'nope' },
    }))!;
    expect(snap.scanRevealed).toBe(false);
    expect(Object.keys(snap.drafts).sort()).toEqual(['/Users/alex/.claude-ops', '/Users/alex/.claude-work', '<default>']);
    expect(snap.drafts['<default>']).toEqual({ key: '<default>', alias: 'claude', import: true });
    expect(snap.drafts[WORK]).toEqual({ key: WORK, alias: 'claude-work', import: true });
    expect(snap.drafts[OPS]).toEqual({ key: OPS, alias: 'claude-ops', import: false });
    expect(snap.edited).toEqual({ [OPS]: { import: true } });
  });

  it('never throws when storage is unavailable or full', () => {
    const throwing = {
      getItem: () => { throw new Error('SecurityError'); },
      setItem: () => { throw new Error('QuotaExceededError'); },
      removeItem: () => { throw new Error('SecurityError'); },
    };
    expect(readOnboardingSnapshot(throwing)).toBeUndefined();
    expect(() => writeOnboardingSnapshot(state(), throwing)).not.toThrow();
    expect(() => writeOnboardingSnapshot(state({ completed: true }), throwing)).not.toThrow();
    expect(readOnboardingSnapshot(undefined)).toBeUndefined();
    expect(() => writeOnboardingSnapshot(state(), undefined)).not.toThrow();
  });
});
