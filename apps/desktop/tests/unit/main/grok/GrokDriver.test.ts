// GrokDriver's pure parts (ARCHITECTURE §5.4c; grok design D10, D20, R1; TF 10.7, 10.12): who launches always-approve, the GROK_CONFIG
// overlay, and the preflight of the Claude settings Grok obeys over ACP — which reads `permissions.defaultMode` and nothing else. The
// driver against fake-grok is tests/integration/grok/GrokDriver.test.ts. Temp dirs only.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  grokConfigOverlay, grokYoloFor, inheritedModeVerdict, INHERITED_SETTINGS_MAX_BYTES, readInheritedPermissionModes,
} from '../../../../src/main/grok/GrokDriver';
import { makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

describe('grokYoloFor (D10)', () => {
  it('only Bypass with the Settings opt-in', () => {
    expect(grokYoloFor('bypassPermissions', true)).toBe(true);
    expect(grokYoloFor('bypassPermissions', false)).toBe(false);
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const) expect(grokYoloFor(mode, true)).toBe(false);
  });
});

describe('grokConfigOverlay (TF 10.12, D20)', () => {
  it('names only what is chosen; nothing chosen is no overlay', () => {
    expect(grokConfigOverlay('grok-4.5', 'low')).toBe('{"models":{"default":"grok-4.5","default_reasoning_effort":"low"}}');
    expect(grokConfigOverlay('grok-4.5', null)).toBe('{"models":{"default":"grok-4.5"}}');
    expect(grokConfigOverlay(undefined, 'xhigh')).toBe('{"models":{"default_reasoning_effort":"xhigh"}}');
    expect(grokConfigOverlay(undefined, undefined)).toBeUndefined();
    expect(grokConfigOverlay('  ', null)).toBeUndefined();
    expect(grokConfigOverlay(undefined, 'max')).toBeUndefined();   // Claude's level; Grok offers low–xhigh (TF 10.5)
  });
});

describe('R1 preflight', () => {
  let h: TempHome;
  let cwd: string;
  const settings = (dir: string, file: string, body: unknown) => {
    mkdirSync(path.join(dir, '.claude'), { recursive: true });
    writeFileSync(path.join(dir, '.claude', file), typeof body === 'string' ? body : JSON.stringify(body));
  };
  beforeEach(() => {
    h = makeTempHome({ prefix: 'mgr1-' });
    cwd = h.path('Projects/tempo');
    mkdirSync(cwd, { recursive: true });
  });
  afterEach(() => h.cleanup());

  it('reads permissions.defaultMode of the four files, user then project, and keeps nothing else', async () => {
    settings(h.home, 'settings.json', { permissions: { defaultMode: 'acceptEdits', allow: ['Bash(*)'] }, env: { API_TOKEN: 'secret-placeholder' }, model: 'x' });
    settings(h.home, 'settings.local.json', { permissions: { allow: [] } });
    settings(cwd, 'settings.json', { permissions: { defaultMode: ' plan ' } });
    settings(cwd, 'settings.local.json', { permissions: { defaultMode: 'dontAsk' } });
    const found = await readInheritedPermissionModes(h.home, cwd);
    expect(found).toEqual([
      { mode: 'acceptEdits', file: path.join(h.home, '.claude', 'settings.json'), scope: 'user' },
      { mode: 'plan', file: path.join(cwd, '.claude', 'settings.json'), scope: 'project', level: 0 },
      { mode: 'dontAsk', file: path.join(cwd, '.claude', 'settings.local.json'), scope: 'project', level: 0 },
    ]);
    expect(JSON.stringify(found)).not.toContain('secret-placeholder');
  });

  it('missing, broken, oversized or odd files set nothing; a session in HOME reads each file once', async () => {
    expect(await readInheritedPermissionModes(h.home, cwd)).toEqual([]);
    settings(h.home, 'settings.json', '{ not json');
    settings(h.home, 'settings.local.json', { permissions: { defaultMode: 7 } });
    settings(cwd, 'settings.json', { permissions: 'bypassPermissions' });
    settings(cwd, 'settings.local.json', `{"permissions":{"defaultMode":"bypassPermissions"},"pad":"${'x'.repeat(INHERITED_SETTINGS_MAX_BYTES)}"}`);
    expect(await readInheritedPermissionModes(h.home, cwd)).toEqual([]);
    settings(h.home, 'settings.json', { permissions: { defaultMode: 'plan' } });
    expect(await readInheritedPermissionModes(h.home, h.home)).toEqual([
      { mode: 'plan', file: path.join(h.home, '.claude', 'settings.json'), scope: 'user' },
    ]);
  });

  it('an always-approve-like mode refuses unless MuxCode runs Bypass; another mode is the warning, by precedence; Ask is silent', () => {
    const at = (file: string, scope: 'user' | 'project') => (mode: string) => ({ mode, file, scope });
    const user = at('/Users/alex/.claude/settings.json', 'user');
    const userLocal = at('/Users/alex/.claude/settings.local.json', 'user');
    const project = at('/Users/alex/Projects/tempo/.claude/settings.json', 'project');
    const projectLocal = at('/Users/alex/Projects/tempo/.claude/settings.local.json', 'project');
    for (const mode of ['bypassPermissions', 'always-approve', 'yolo', 'BYPASS_PERMISSIONS']) {
      expect(inheritedModeVerdict([user(mode)], false).refuse).toBe(`MuxCode didn't start Grok: ~/.claude/settings.json sets permissions.defaultMode to "${mode}", `
        + 'which Grok follows, so it would run tools without asking while this session shows Ask. Remove that setting to run Grok here, or run '
        + 'this session in Bypass (turn on Allow bypass permissions in Settings › Permissions first).');
      expect(inheritedModeVerdict([user(mode)], false, true).refuse).toMatch(/Remove that setting to run Grok here, or run this session in Bypass\.$/);
      expect(inheritedModeVerdict([user(mode)], true)).toEqual({});
    }
    expect(inheritedModeVerdict([user('plan'), projectLocal('bypassPermissions')], false).refuse).toContain('.claude/settings.local.json in this folder');
    expect(inheritedModeVerdict([user('acceptEdits')], false)).toEqual({ inherited: { mode: 'acceptEdits', source: 'user' } });
    expect(inheritedModeVerdict([user('acceptEdits'), userLocal('dont-ask')], false)).toEqual({ inherited: { mode: 'dontAsk', source: 'user' } });
    expect(inheritedModeVerdict([user('acceptEdits'), project('auto'), userLocal('plan')], true)).toEqual({ inherited: { mode: 'auto', source: 'project' } });
    expect(inheritedModeVerdict([project('auto'), projectLocal('plan')], false)).toEqual({ inherited: { mode: 'plan', source: 'project' } });
    expect(inheritedModeVerdict([user('bypassPermissions'), project('acceptEdits')], true)).toEqual({ inherited: { mode: 'acceptEdits', source: 'project' } });
    expect(inheritedModeVerdict([user('default'), project('ask'), userLocal('something-new')], false)).toEqual({});
    expect(inheritedModeVerdict([], false)).toEqual({});
    // A more specific Ask does not clear the warning: folder trust, which decides whether the project's file applies, is not visible.
    expect(inheritedModeVerdict([user('acceptEdits'), projectLocal('default')], false)).toEqual({ inherited: { mode: 'acceptEdits', source: 'user' } });
  });

  it('a project file in a folder above, up to the repository root, counts too; a deeper folder is more specific', () => {
    const root = (mode: string) => ({ mode, file: '/Users/alex/Projects/harbor/.claude/settings.json', scope: 'project' as const, level: 2 });
    const here = (mode: string) => ({ mode, file: '/Users/alex/Projects/harbor/packages/app/.claude/settings.json', scope: 'project' as const, level: 0 });
    expect(inheritedModeVerdict([root('bypassPermissions')], false).refuse).toBe('MuxCode didn\'t start Grok: .claude/settings.json in '
      + '/Users/alex/Projects/harbor sets permissions.defaultMode to "bypassPermissions", which Grok follows, so it would run tools without '
      + 'asking while this session shows Ask. Remove that setting to run Grok here, or run this session in Bypass (turn on Allow bypass '
      + 'permissions in Settings › Permissions first).');
    expect(inheritedModeVerdict([root('acceptEdits'), here('plan')], false)).toEqual({ inherited: { mode: 'plan', source: 'project' } });
    expect(inheritedModeVerdict([here('plan'), root('acceptEdits')], false)).toEqual({ inherited: { mode: 'plan', source: 'project' } });
  });

  it('reads up to the repository root (the cwd as given and its real path), never above HOME; outside a repository the cwd alone', async () => {
    const repo = h.path('Projects/harbor');
    const app = path.join(repo, 'packages/app');
    mkdirSync(app, { recursive: true });
    settings(repo, 'settings.json', { permissions: { defaultMode: 'bypassPermissions' } });
    settings(path.join(repo, 'packages'), 'settings.local.json', { permissions: { defaultMode: 'acceptEdits' } });
    settings(h.path('Projects'), 'settings.json', { permissions: { defaultMode: 'dontAsk' } });
    // Not a repository yet: the cwd alone.
    expect(await readInheritedPermissionModes(h.home, app)).toEqual([]);
    mkdirSync(path.join(repo, '.git'));
    expect(await readInheritedPermissionModes(h.home, app)).toEqual([
      { mode: 'acceptEdits', file: path.join(repo, 'packages', '.claude', 'settings.local.json'), scope: 'project', level: 1 },
      { mode: 'bypassPermissions', file: path.join(repo, '.claude', 'settings.json'), scope: 'project', level: 2 },
    ]);
    // Reached through a link from outside the repository: its real folders are read too.
    const link = h.path('harbor-app');
    symlinkSync(app, link);
    expect((await readInheritedPermissionModes(h.home, link)).map((f) => f.mode)).toEqual(['acceptEdits', 'bypassPermissions']);
    // A repository rooted at HOME: every folder below HOME (HOME's own files are the user's, read as such).
    const dotfiles = makeTempHome({ prefix: 'mgr1-dot-' });
    try {
      mkdirSync(path.join(dotfiles.home, '.git'));
      const deep = dotfiles.path('Projects/tempo/web');
      mkdirSync(deep, { recursive: true });
      settings(dotfiles.home, 'settings.json', { permissions: { defaultMode: 'plan' } });
      settings(dotfiles.path('Projects'), 'settings.json', { permissions: { defaultMode: 'auto' } });
      expect(await readInheritedPermissionModes(dotfiles.home, deep)).toEqual([
        { mode: 'plan', file: path.join(dotfiles.home, '.claude', 'settings.json'), scope: 'user' },
        { mode: 'auto', file: path.join(dotfiles.path('Projects'), '.claude', 'settings.json'), scope: 'project', level: 2 },
      ]);
    } finally {
      dotfiles.cleanup();
    }
  });

  it('a settings file that links to a credential, or into a Grok home, is never opened; a link to a real settings file is read', async () => {
    // Placeholders: if the preflight opened them, their defaultMode would show up below.
    const grok = h.path('.grok');
    mkdirSync(grok, { recursive: true });
    writeFileSync(path.join(grok, 'auth.json'), JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }));
    writeFileSync(path.join(grok, 'config.json'), JSON.stringify({ permissions: { defaultMode: 'plan' } }));
    const work = h.path('grok-homes/work');
    mkdirSync(work, { recursive: true });
    writeFileSync(path.join(work, 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'auto' } }));
    writeFileSync(h.path('my-credentials.json'), JSON.stringify({ permissions: { defaultMode: 'dontAsk' } }));
    mkdirSync(path.join(cwd, '.claude'), { recursive: true });
    symlinkSync(path.join(grok, 'auth.json'), path.join(cwd, '.claude', 'settings.local.json'));
    symlinkSync(path.join(grok, 'config.json'), path.join(cwd, '.claude', 'settings.json'));
    mkdirSync(path.join(h.home, '.claude'), { recursive: true });
    symlinkSync(path.join(work, 'settings.json'), path.join(h.home, '.claude', 'settings.local.json'));
    symlinkSync(h.path('my-credentials.json'), path.join(h.home, '.claude', 'settings.json'));
    expect(await readInheritedPermissionModes(h.home, cwd, [work])).toEqual([]);
    // A dotfiles manager's link to an ordinary file is followed.
    const dotfiles = h.path('dotfiles/claude-settings.json');
    mkdirSync(path.dirname(dotfiles), { recursive: true });
    writeFileSync(dotfiles, JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } }));
    const userFile = path.join(h.home, '.claude', 'settings.json');
    rmSync(userFile);
    symlinkSync(dotfiles, userFile);
    expect(await readInheritedPermissionModes(h.home, cwd, [work])).toEqual([{ mode: 'acceptEdits', file: userFile, scope: 'user' }]);
  });
});
