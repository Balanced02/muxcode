import { describe, expect, it } from 'vitest';
import { defaultSettings, migrateSettings } from '../../src/main/settings';
import { defaultReposRoots } from '../../src/main/repos/RecentRepos';

const HOME = '/Users/alex';
const exists = (present: string[]) => (p: string) => present.includes(p);

describe('settings defaults (§5.1c)', () => {
  it('builds home-relative defaults', () => {
    const d = defaultSettings(`${HOME}/`, exists([`${HOME}/Projects`, `${HOME}/code`]));
    expect(d).toEqual({
      onboardingComplete: false, claudeBinary: 'bundled', idlePollMinutes: 10, warnThresholdPct: 85, confirmCrossOrgSwitch: true,
      theme: 'system', newAccountDirPrefix: `${HOME}/.claude-`, defaultPermissionMode: 'default',
      worktreesRoot: `${HOME}/.muxcode/worktrees`, reposRoots: [`${HOME}/Projects`, `${HOME}/code`], rightPanelOpen: true, offerShellAliases: true,
      defaultEffort: null,
    });
    expect('defaultAccountId' in d).toBe(false);
    expect('customBinaryPath' in d).toBe(false);
    expect(defaultReposRoots(HOME, exists([`${HOME}/src`, `${HOME}/Developer`]))).toEqual([`${HOME}/Developer`, `${HOME}/src`]);
    expect(defaultReposRoots(`${HOME}//`, exists([`${HOME}/Projects`]))).toEqual([`${HOME}/Projects`]);
    expect(defaultReposRoots(HOME, () => false)).toEqual([]);
  });

  it('merges known, well-typed keys over the defaults', () => {
    const d = defaultSettings(HOME, () => false);
    expect(migrateSettings(undefined, d)).toEqual(d);
    expect(migrateSettings(null, d)).toEqual(d);
    expect(migrateSettings('{"theme":"dark"}', d)).toEqual(d);
    expect(migrateSettings([1, 2], d)).toEqual(d);
    const m = migrateSettings({
      onboardingComplete: true, theme: 'dark', defaultAccountId: 'acc-1', reposRoots: [`${HOME}/work`], rightPanelOpen: false,
      warnThresholdPct: 90, defaultPermissionMode: 'plan', unknownKey: 1,
    }, d);
    expect(m).toEqual({ ...d, onboardingComplete: true, theme: 'dark', defaultAccountId: 'acc-1', reposRoots: [`${HOME}/work`], rightPanelOpen: false, warnThresholdPct: 90, defaultPermissionMode: 'plan' });
    const bad = migrateSettings({ theme: 'blue', idlePollMinutes: -1, warnThresholdPct: 150, reposRoots: ['', 3], defaultPermissionMode: 'auto', worktreesRoot: '', claudeBinary: 'x' }, d);
    expect(bad).toEqual(d);
    // defaults are not aliased
    m.reposRoots.push('/tmp/x');
    expect(d.reposRoots).toEqual([]);
  });

  it('rejects non-absolute and `~` paths (config dirs must be exact absolute strings, TF 1.3)', () => {
    const d = defaultSettings(HOME, () => false);
    const relative = migrateSettings({
      newAccountDirPrefix: '~/.claude-', worktreesRoot: 'worktrees', customBinaryPath: 'bin/claude', reposRoots: [`${HOME}/Projects`, '~/code'],
    }, d);
    expect(relative).toEqual(d);
    expect(migrateSettings({ newAccountDirPrefix: '$HOME/.claude-' }, d).newAccountDirPrefix).toBe(`${HOME}/.claude-`);
    expect(migrateSettings({ worktreesRoot: '/tmp/wt\0x' }, d).worktreesRoot).toBe(`${HOME}/.muxcode/worktrees`);
    const ok = migrateSettings({ newAccountDirPrefix: '/Volumes/Work/claude-', worktreesRoot: '/Volumes/Work/wt', customBinaryPath: '/opt/homebrew/bin/claude', reposRoots: [] }, d);
    expect(ok).toMatchObject({ newAccountDirPrefix: '/Volumes/Work/claude-', worktreesRoot: '/Volumes/Work/wt', customBinaryPath: '/opt/homebrew/bin/claude', reposRoots: [] });
  });

  it('validates an app.updateSettings patch the same way, and clears keys set to undefined', () => {
    const d = defaultSettings(HOME, () => false);
    const current = migrateSettings({ defaultAccountId: 'acc-1', customBinaryPath: '/opt/homebrew/bin/claude', claudeBinary: 'custom' }, d);
    const patched = migrateSettings({ ...current, defaultAccountId: undefined, theme: 'light', warnThresholdPct: 'high' }, d);
    expect(patched.defaultAccountId).toBeUndefined();
    expect(patched.theme).toBe('light');
    expect(patched.warnThresholdPct).toBe(85);
    expect(patched.customBinaryPath).toBe('/opt/homebrew/bin/claude');
    const cleared = migrateSettings({ ...patched, customBinaryPath: undefined, claudeBinary: 'bundled' }, d);
    expect(cleared.customBinaryPath).toBeUndefined();
    // prototype keys in settings.json never leak into the result
    const polluted = migrateSettings(JSON.parse('{"__proto__":{"theme":"dark"},"constructor":1}'), d);
    expect(polluted).toEqual(d);
    expect(({} as Record<string, unknown>).theme).toBeUndefined();
  });

  it('defaultEffort: a known level or null (model default); anything else and a cleared key fall back to null', () => {
    const d = defaultSettings(HOME, () => false);
    expect(d.defaultEffort).toBeNull();
    expect(migrateSettings({ defaultEffort: 'xhigh' }, d).defaultEffort).toBe('xhigh');
    expect(migrateSettings({ defaultEffort: 'max' }, d).defaultEffort).toBe('max');
    const high = migrateSettings({ defaultEffort: 'high' }, d);
    expect(migrateSettings({ ...high, defaultEffort: null }, d).defaultEffort).toBeNull();
    expect(migrateSettings({ ...high, defaultEffort: undefined }, d).defaultEffort).toBeNull();
    for (const bad of ['ultra', 'High', 3, true, {}]) expect(migrateSettings({ defaultEffort: bad }, d).defaultEffort).toBeNull();
  });
});
