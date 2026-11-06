import { REMOTE_DEFAULT_PORT } from '@protocol/crypto';
import { describe, expect, it } from 'vitest';
import { NOTIFICATION_DEFAULTS } from '@shared/notifications';
import { defaultSettings, migrateSettings } from '../../src/main/settings';
import { defaultReposRoots } from '../../src/main/repos/RecentRepos';

const HOME = '/Users/alex';
const exists = (present: string[]) => (p: string) => present.includes(p);

describe('settings defaults (§5.1c)', () => {
  it('builds home-relative defaults', () => {
    const d = defaultSettings(`${HOME}/`, exists([`${HOME}/Projects`, `${HOME}/code`]));
    expect(d).toEqual({
      onboardingComplete: false, claudeBinary: 'bundled', idlePollMinutes: 10, warnThresholdPct: 85, confirmCrossOrgSwitch: true,
      theme: 'system', uiScale: 1, newAccountDirPrefix: `${HOME}/.claude-`, defaultPermissionMode: 'default',
      allowBypassPermissions: false, bypassConfirmed: false,
      worktreesRoot: `${HOME}/.muxcode/worktrees`, reposRoots: [`${HOME}/Projects`, `${HOME}/code`], rightPanelOpen: true, offerShellAliases: true,
      defaultEffort: null, claudeInChrome: false,
      // Remote control is off and the socket is unbound until the owner turns it on (docs/REMOTE.md §5.1).
      remoteEnabled: false, remotePort: REMOTE_DEFAULT_PORT, remoteTailscale: false,
      // All three events on, badge on, Glass / Tink (§5.8b).
      notifications: { approvals: true, turns: true, limits: true, badge: true, needsYouSound: 'Glass', doneSound: 'Tink' },
      // The Agents tab opens on the phase graph (DESIGN §6.1 "Agents view styles").
      agentsView: 'graph',
      // A plain mouse-wheel notch zooms the graph; a trackpad still pans (DESIGN §6.1, Zoom).
      graphMouseWheel: 'zoom',
      // WebFetch monitors show MuxCode's own picture of the page (ARCHITECTURE §5.8f, DESIGN §6.1).
      agentPageSnapshots: true,
      // Computer control is off, off for new sessions even once on, and not set up (ARCHITECTURE §5.21).
      computerControl: false,
      computerNewSessions: false,
      computerSetupDone: false,
    });
    expect(d.notifications).toEqual(NOTIFICATION_DEFAULTS);
    expect('defaultAccountId' in d).toBe(false);
    expect('customBinaryPath' in d).toBe(false);
    expect('defaultBrowserProfileId' in d).toBe(false);
    expect(defaultReposRoots(HOME, exists([`${HOME}/src`, `${HOME}/Developer`]))).toEqual([`${HOME}/Developer`, `${HOME}/src`]);
    expect(defaultReposRoots(`${HOME}//`, exists([`${HOME}/Projects`]))).toEqual([`${HOME}/Projects`]);
    expect(defaultReposRoots(HOME, () => false)).toEqual([]);
  });

  it('uiScale is snapped to the ladder, never merely range-checked (§5.1c)', () => {
    const d = defaultSettings(HOME, () => true);
    expect(d.uiScale).toBe(1);
    const scale = (raw: unknown) => migrateSettings({ uiScale: raw }, d).uiScale;
    expect(scale(1.2)).toBe(1.2);
    expect(scale(1.17)).toBe(1.2);          // an off-ladder value lands on the nearest step
    expect(scale(3)).toBe(1.5);             // a hand-edited settings.json cannot launch the app at 300 %
    expect(scale(0.1)).toBe(0.9);
    expect(scale(-1)).toBe(0.9);
    for (const junk of [NaN, Infinity, 'big', null, {}]) expect(scale(junk)).toBe(1);
    expect(migrateSettings({ uiScale: undefined }, d).uiScale).toBe(1);
  });

  it('merges known, well-typed keys over the defaults', () => {
    const d = defaultSettings(HOME, () => false);
    expect(migrateSettings(undefined, d)).toEqual(d);
    expect(migrateSettings(null, d)).toEqual(d);
    expect(migrateSettings('{"theme":"dark"}', d)).toEqual(d);
    expect(migrateSettings([1, 2], d)).toEqual(d);
    const m = migrateSettings({
      onboardingComplete: true, theme: 'dark', defaultAccountId: 'acc-1', reposRoots: [`${HOME}/work`], rightPanelOpen: false,
      warnThresholdPct: 90, defaultPermissionMode: 'plan', allowBypassPermissions: true, bypassConfirmed: true, unknownKey: 1,
    }, d);
    expect(m).toEqual({ ...d, onboardingComplete: true, theme: 'dark', defaultAccountId: 'acc-1', reposRoots: [`${HOME}/work`], rightPanelOpen: false, warnThresholdPct: 90, defaultPermissionMode: 'plan', allowBypassPermissions: true, bypassConfirmed: true });
    // `auto` is a valid default (default|acceptEdits|plan|auto), so it survives; the rest of the object is junk and falls back.
    const bad = migrateSettings({ theme: 'blue', idlePollMinutes: -1, warnThresholdPct: 150, reposRoots: ['', 3], defaultPermissionMode: 'auto', worktreesRoot: '', claudeBinary: 'x' }, d);
    expect(bad).toEqual({ ...d, defaultPermissionMode: 'auto' });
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

  it('notifications: switches keep their type, a sound is a known name or null, and anything else falls back (§5.8b)', () => {
    const d = defaultSettings(HOME, () => false);
    expect(migrateSettings({}, d).notifications).toEqual(NOTIFICATION_DEFAULTS);
    expect(migrateSettings({ notifications: { turns: false, badge: false } }, d).notifications)
      .toEqual({ ...NOTIFICATION_DEFAULTS, turns: false, badge: false });
    // null is the only way to silence a family; an unknown name is a macOS that dropped the sound, so it falls back rather than
    // going quiet — a silent "needs you" is the one failure the owner would not notice.
    expect(migrateSettings({ notifications: { needsYouSound: null, doneSound: 'Submarine' } }, d).notifications)
      .toEqual({ ...NOTIFICATION_DEFAULTS, needsYouSound: null, doneSound: 'Submarine' });
    expect(migrateSettings({ notifications: { needsYouSound: 'Nonesuch', doneSound: 7 } }, d).notifications).toEqual(NOTIFICATION_DEFAULTS);
    for (const bad of [null, 'off', 3, [], { approvals: 'yes', turns: 0 }]) {
      expect(migrateSettings({ notifications: bad }, d).notifications).toEqual(NOTIFICATION_DEFAULTS);
    }
    // A patch that names only one field resets the rest of the group: services.ts merges a Notifications patch over the current
    // object before it gets here, which is what makes "flip one switch" safe (§5.1c).
    const off = migrateSettings({ notifications: { approvals: false, turns: false } }, d);
    expect(migrateSettings({ ...off, notifications: { badge: false } }, d).notifications)
      .toEqual({ ...NOTIFICATION_DEFAULTS, badge: false });
  });

  it('Grok binary and home prefix (§2e): never defaulted, kept only when valid, cleared by undefined', () => {
    const d = defaultSettings(HOME, () => false);
    // A settings.json without them stays as it was: no key is added, so its bytes do not change.
    for (const key of ['grokBinary', 'customGrokBinaryPath', 'newGrokAccountDirPrefix', 'copilotBinary', 'customCopilotBinaryPath', 'newCopilotAccountDirPrefix']) expect(key in d, key).toBe(false);
    expect(migrateSettings({}, d)).toEqual(d);
    const set = migrateSettings({ grokBinary: 'custom', customGrokBinaryPath: '/opt/homebrew/bin/grok', newGrokAccountDirPrefix: '/Volumes/Work/grok-' }, d);
    expect(set).toEqual({ ...d, grokBinary: 'custom', customGrokBinaryPath: '/opt/homebrew/bin/grok', newGrokAccountDirPrefix: '/Volumes/Work/grok-' });
    expect(migrateSettings({ grokBinary: 'system' }, d).grokBinary).toBe('system');
    // 'bundled' is Claude's only: no grok ships inside MuxCode.
    const bad = migrateSettings({ grokBinary: 'bundled', customGrokBinaryPath: 'bin/grok', newGrokAccountDirPrefix: '~/.grok-' }, d);
    expect(bad).toEqual(d);
    expect(migrateSettings({ newGrokAccountDirPrefix: '/tmp/g\0x' }, d)).toEqual(d);
    const cleared = migrateSettings({ ...set, grokBinary: undefined, customGrokBinaryPath: undefined, newGrokAccountDirPrefix: undefined }, d);
    expect(cleared).toEqual(d);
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

  it('defaultPermissionMode accepts default|acceptEdits|plan|auto only (never bypassPermissions or dontAsk)', () => {
    const d = defaultSettings(HOME, () => false);
    for (const m of ['default', 'acceptEdits', 'plan', 'auto'] as const) {
      expect(migrateSettings({ defaultPermissionMode: m }, d).defaultPermissionMode).toBe(m);
    }
    // bypassPermissions & dontAsk are not valid defaults (research §Enum): they fall back to the default's value.
    for (const bad of ['bypassPermissions', 'dontAsk', 'manual', 'Default', 3, null, {}]) {
      expect(migrateSettings({ defaultPermissionMode: bad }, d).defaultPermissionMode).toBe('default');
    }
  });

  it('agentsView (DESIGN §6.1): graph, office or list; default graph; anything else falls back; undefined clears it to graph', () => {
    const d = defaultSettings(HOME, () => false);
    expect(d.agentsView).toBe('graph');
    for (const v of ['graph', 'office', 'list'] as const) expect(migrateSettings({ agentsView: v }, d).agentsView).toBe(v);
    for (const bad of ['Graph', 'office3d', 'night-shift', '', 1, true, null, {}, ['list']]) {
      expect(migrateSettings({ agentsView: bad }, d).agentsView).toBe('graph');
    }
    const set = migrateSettings({ agentsView: 'list' }, d);
    expect(migrateSettings({ ...set, agentsView: undefined }, d).agentsView).toBe('graph');
  });

  it('graphMouseWheel (DESIGN §6.1 Zoom): zoom or scroll; default zoom; anything else falls back; undefined clears it to zoom', () => {
    const d = defaultSettings(HOME, () => false);
    expect(d.graphMouseWheel).toBe('zoom');
    for (const v of ['zoom', 'scroll'] as const) expect(migrateSettings({ graphMouseWheel: v }, d).graphMouseWheel).toBe(v);
    for (const bad of ['Zoom', 'pan', 'scrolls', '', 0, false, null, {}, ['scroll']]) {
      expect(migrateSettings({ graphMouseWheel: bad }, d).graphMouseWheel).toBe('zoom');
    }
    const set = migrateSettings({ graphMouseWheel: 'scroll' }, d);
    expect(migrateSettings({ ...set, graphMouseWheel: undefined }, d).graphMouseWheel).toBe('zoom');
  });

  it('agentPageSnapshots (§5.8f): a boolean, default true; anything else falls back; undefined clears it to true', () => {
    const d = defaultSettings(HOME, () => false);
    expect(d.agentPageSnapshots).toBe(true);
    for (const v of [true, false]) expect(migrateSettings({ agentPageSnapshots: v }, d).agentPageSnapshots).toBe(v);
    for (const bad of ['no', 'false', 1, 0, null, {}, []]) expect(migrateSettings({ agentPageSnapshots: bad }, d).agentPageSnapshots).toBe(true);
    const off = migrateSettings({ agentPageSnapshots: false }, d);
    expect(migrateSettings({ ...off, agentPageSnapshots: undefined }, d).agentPageSnapshots).toBe(true);
  });

  it('claudeInChrome (TF 5.13): a boolean, default false, clearable', () => {
    const d = defaultSettings(HOME, () => false);
    expect(migrateSettings({ claudeInChrome: true }, d).claudeInChrome).toBe(true);
    for (const bad of ['yes', 1, null]) expect(migrateSettings({ claudeInChrome: bad }, d).claudeInChrome).toBe(false);
    expect(migrateSettings({ claudeInChrome: undefined }, d).claudeInChrome).toBe(false);
  });

  it('defaultBrowserProfileId (§5.19): a profile id (8–64 letters, digits, dashes) or nothing; anything else is dropped, undefined clears it', () => {
    const d = defaultSettings(HOME, () => false);
    const id = '11111111-2222-4333-8444-555555555555';
    expect(migrateSettings({ defaultBrowserProfileId: id }, d).defaultBrowserProfileId).toBe(id);
    expect(migrateSettings({ defaultBrowserProfileId: 'bprof-harbor-tools' }, d).defaultBrowserProfileId).toBe('bprof-harbor-tools');
    expect(migrateSettings({ defaultBrowserProfileId: 'abcd1234' }, d).defaultBrowserProfileId).toBe('abcd1234');
    expect(migrateSettings({ defaultBrowserProfileId: 'a'.repeat(64) }, d).defaultBrowserProfileId).toBe('a'.repeat(64));
    for (const bad of ['', 'short', 'abc1234', 'a'.repeat(65), '../profiles', 'bprof harbor', 'bprof_harbor_tools', 'bprof-harbor/tools', `${id}\n`, 12345678, true, null, {}, ['bprof-harbor-tools']]) {
      const m = migrateSettings({ defaultBrowserProfileId: bad }, d);
      expect(m.defaultBrowserProfileId).toBeUndefined();
      expect('defaultBrowserProfileId' in m).toBe(false);
    }
    const set = migrateSettings({ defaultBrowserProfileId: id }, d);
    const cleared = migrateSettings({ ...set, defaultBrowserProfileId: undefined }, d);
    expect('defaultBrowserProfileId' in cleared).toBe(false);
    expect(cleared).toEqual(d);
  });

  it('allowBypassPermissions and bypassConfirmed: booleans only, default false, clearable', () => {
    const d = defaultSettings(HOME, () => false);
    expect(d.allowBypassPermissions).toBe(false);
    expect(d.bypassConfirmed).toBe(false);
    const on = migrateSettings({ allowBypassPermissions: true, bypassConfirmed: true }, d);
    expect(on).toMatchObject({ allowBypassPermissions: true, bypassConfirmed: true });
    // a non-boolean is ignored (keeps the default); undefined clears back to the default false in an updateSettings patch
    for (const bad of ['true', 1, null, {}]) expect(migrateSettings({ allowBypassPermissions: bad }, d).allowBypassPermissions).toBe(false);
    expect(migrateSettings({ ...on, allowBypassPermissions: undefined, bypassConfirmed: undefined }, d)).toMatchObject({ allowBypassPermissions: false, bypassConfirmed: false });
  });
});
