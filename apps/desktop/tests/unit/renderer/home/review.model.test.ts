// Adversarial review of the renderer-home pure rules: branch-name edge cases git refuses, worktree support from git.branches, clone URL
// validation (paste detection vs the New project field), drop handling and sidebar scale (50 projects, 200 sessions).
import { describe, expect, it } from 'vitest';
import type { Account, Conversation, Project, SessionSummary } from '@shared/models';
import { branchNameError, defaultBranchFor, slugifySessionName, worktreeSupport } from '../../../../src/renderer/src/components/home/newSessionModel';
import { isCloneUrl, looksLikeGitUrl, repoNameFromUrl } from '../../../../src/renderer/src/components/home/projectActions';
import { buildGroups, queryTokens, visibleSessions } from '../../../../src/renderer/src/components/sidebar/sidebarModel';
import { disconnectOptions } from '../../../../src/renderer/src/components/accounts/accountsModel';

describe('branchNameError: refs git refuses', () => {
  it('rejects HEAD', () => {
    expect(branchNameError('HEAD')).toContain('HEAD');
  });

  it('treats an existing branch as taken case-insensitively (refs are files on a case-insensitive volume)', () => {
    expect(branchNameError('Main', ['main'])).toBe('A branch named main already exists');
    expect(branchNameError('SESSION/Calendar', ['session/calendar'])).toContain('already exists');
  });

  it('rejects file/directory clashes in refs/heads', () => {
    const existing = ['main', 'feature/carer-home'];
    expect(branchNameError('feature', existing)).toContain('feature/carer-home');
    expect(branchNameError('main/follow-up', existing)).toContain('A branch named main already exists');
    expect(branchNameError('feature/carer', existing)).toBeUndefined();
    expect(branchNameError('feature-carer-home', existing)).toBeUndefined();
  });

  it('names that slugify to nothing still produce a valid default branch', () => {
    for (const name of ['🚀🚀', '日本語のセッション', '   ', '---', '../..']) {
      expect(slugifySessionName(name)).toBe('');
      expect(branchNameError(defaultBranchFor(name))).toBeUndefined();
    }
    expect(branchNameError(defaultBranchFor('x'.repeat(500)))).toBeUndefined();
  });

  it('every generated branch passes the validator', () => {
    for (const name of ['Fix: "Café" header (v2)!!', 'a.lock', '.hidden', 'end.', 'a..b', 'HEAD', '@{1}', 'x/y', '-dash']) {
      expect(branchNameError(defaultBranchFor(name))).toBeUndefined();
    }
  });
});

describe('worktreeSupport', () => {
  it('git.branches never rejects, so a folder that is not a repository is recognised from its answer', () => {
    expect(worktreeSupport(null).ok).toBe(false);
    expect(worktreeSupport({ local: [] })).toEqual({ ok: false, reason: 'not a git repository' });
    expect(worktreeSupport({ local: [], current: 'main' })).toEqual({ ok: false, reason: 'no commits yet' });
    expect(worktreeSupport({ local: ['main'] })).toEqual({ ok: true });
    expect(worktreeSupport({ local: ['main'], current: undefined })).toEqual({ ok: true });   // detached HEAD
  });
});

describe('clone URL validation', () => {
  it('the New project field accepts self-hosted URLs without .git; paste detection stays strict', () => {
    const selfHosted = 'https://git.example.com/acme/harbor';
    expect(isCloneUrl(selfHosted)).toBe(true);
    expect(looksLikeGitUrl(selfHosted)).toBe(false);
    for (const ok of ['https://github.com/acme/harbor.git', 'git@git.example.com:acme/harbor.git', 'ssh://git@git.example.com:2222/acme/harbor.git', 'git://git.example.com/harbor.git']) {
      expect(isCloneUrl(ok)).toBe(true);
      expect(looksLikeGitUrl(ok)).toBe(true);
    }
  });

  it.each([
    ['option injection', '--upload-pack=touch /tmp/x'],
    ['option as scp user', '-oProxyCommand=x@git.example.com:acme/harbor.git'],
    ['ext transport', 'ext::sh -c touch% /tmp/x'],
    ['ext transport without spaces', 'ext::touch'],
    ['fd transport', 'fd::17'],
    ['file URL', 'file:///Users/alex/Projects/harbor'],
    ['local path', '/Users/alex/Projects/harbor'],
    ['home path', '~/Projects/harbor'],
    ['host only', 'https://github.com/'],
    ['query string', 'https://github.com/acme/harbor?tab=readme'],
    ['fragment', 'https://github.com/acme/harbor#readme'],
    ['two lines', 'https://github.com/acme/harbor.git\nhttps://github.com/acme/tempo.git'],
    ['a command', 'git clone https://github.com/acme/harbor.git'],
    ['empty', '   '],
    ['too long', `https://github.com/acme/${'a'.repeat(3000)}.git`],
  ])('rejects %s', (_label, url) => {
    expect(isCloneUrl(url)).toBe(false);
    expect(looksLikeGitUrl(url)).toBe(false);
  });

  it('derives the folder git creates, like main does', () => {
    expect(repoNameFromUrl('https://github.com/acme/harbor.git/')).toBe('harbor');
    expect(repoNameFromUrl('git@git.example.com:harbor.git')).toBe('harbor');
    expect(repoNameFromUrl('ssh://git@git.example.com:2222/acme/nimbus-api')).toBe('nimbus-api');
  });
});

describe('disconnect options never offer a logout for imported profiles', () => {
  it('whatever the origin or config dir', () => {
    for (const configDir of [null, '/Users/alex/.claude', '/Users/alex/.claude-work', '/Users/alex/Library/Application Support/MuxCode/profiles/x']) {
      expect(disconnectOptions({ alias: 'claude-work', appOwned: false, configDir }).map((o) => o.action)).toEqual(['forget']);
    }
  });
});

// ---- scale ----------------------------------------------------------------------------------------------------------------------

function stress(projectCount: number, sessionsInFirst: number): { projects: Project[]; summaries: SessionSummary[]; accounts: Account[] } {
  const accounts = [{ id: 'acc-claude', alias: 'claude' }, { id: 'acc-work', alias: 'claude-work' }] as Account[];
  const projects = Array.from({ length: projectCount }, (_, i): Project => ({ id: `p${i}`, name: `Harbor ${i}`, path: `/Users/alex/Projects/harbor-${i}`, addedAt: i }));
  const summaries: SessionSummary[] = [];
  const conv = (id: string, projectId: string, title: string, updatedAt: number): Conversation => ({
    id, projectId, title, cwd: `/Users/alex/Projects/${projectId}`, createdAt: 0, updatedAt, permissionMode: 'default', segments: [], origin: 'app',
  });
  for (let i = 0; i < sessionsInFirst; i++) summaries.push({ conversation: conv(`s${i}`, 'p0', `Carer home pass ${i}`, i), status: 'idle', accountId: i % 2 ? 'acc-work' : 'acc-claude' });
  for (let p = 1; p < projectCount; p++) {
    for (let i = 0; i < 4; i++) summaries.push({ conversation: conv(`p${p}s${i}`, `p${p}`, `Routine ${p}.${i}`, 1000 + p), status: 'idle', accountId: 'acc-claude' });
  }
  return { projects, summaries, accounts };
}

describe('sidebar scale', () => {
  it('50 projects and a 200-session group group, search and slice quickly', () => {
    const data = stress(50, 200);
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) {
      const groups = buildGroups({ ...data, query: i % 2 ? 'pass 1' : '' });
      for (const g of groups) visibleSessions(g.sessions);
    }
    const perBuild = (performance.now() - t0) / 20;
    expect(perBuild).toBeLessThan(25);

    const groups = buildGroups(data);
    expect(groups).toHaveLength(50);
    expect(groups[0]!.sessions).toHaveLength(200);
    expect(visibleSessions(groups[0]!.sessions)).toMatchObject({ hidden: 192 });
    expect(visibleSessions(groups[0]!.sessions).shown).toHaveLength(8);
  });

  it('search input with regex characters is matched literally', () => {
    const data = stress(2, 3);
    data.summaries[0]!.conversation.title = 'Fix (a+b)* [draft]';
    expect(queryTokens('  (a+b)*   [draft] ')).toEqual(['(a+b)*', '[draft]']);
    expect(buildGroups({ ...data, query: '(a+b)* [draft]' }).flatMap((g) => g.sessions.map((s) => s.conversation.id))).toEqual(['s0']);
  });

  it('sessions of a project that is not listed are not shown anywhere', () => {
    const data = stress(2, 2);
    data.summaries.push({ ...data.summaries[0]!, conversation: { ...data.summaries[0]!.conversation, id: 'orphan', projectId: 'gone' } });
    expect(buildGroups(data).flatMap((g) => g.sessions.map((s) => s.conversation.id))).not.toContain('orphan');
  });

  it('a selected session already among the first eight is not duplicated', () => {
    const data = stress(1, 12);
    const sessions = buildGroups(data)[0]!.sessions;
    const first = sessions[0]!.conversation.id;
    const { shown, hidden } = visibleSessions(sessions, { selectedId: first });
    expect(shown.filter((s) => s.conversation.id === first)).toHaveLength(1);
    expect(shown).toHaveLength(8);
    expect(hidden).toBe(4);
  });
});
