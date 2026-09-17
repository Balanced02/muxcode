// Which git GitService runs (ARCHITECTURE §5.10 "Git binary"): the first git on the login-shell PATH that is not Apple's /usr/bin/git stub.
import { describe, expect, it } from 'vitest';
import { gitSearchDirs, resolveGitBinary } from '../../../src/main/git/gitBinary';

const fs = (executables: string[], links: Record<string, string> = {}) => ({
  isExecutable: (p: string) => executables.includes(p),
  realpath: (p: string) => links[p] ?? p,
});

describe('resolveGitBinary', () => {
  it('searches the PATH in order, then Homebrew and /usr/bin', () => {
    expect(gitSearchDirs('/usr/bin:/Users/alex/.local/bin:relative:/opt/homebrew/bin/:')).toEqual(
      ['/usr/bin', '/Users/alex/.local/bin', '/opt/homebrew/bin', '/usr/local/bin']);
    expect(gitSearchDirs(undefined)).toEqual(['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']);
  });

  it('prefers the first git that is not the stub, even when /usr/bin comes first', async () => {
    const r = await resolveGitBinary('/usr/bin:/bin:/opt/homebrew/bin', { ...fs(['/usr/bin/git', '/opt/homebrew/bin/git']), developerToolsInstalled: async () => false });
    expect(r).toEqual({ path: '/opt/homebrew/bin/git' });
  });

  it('finds Homebrew git with a launchd-minimal PATH (app started from Finder)', async () => {
    expect(await resolveGitBinary('/usr/bin:/bin:/usr/sbin:/sbin', fs(['/usr/bin/git', '/usr/local/bin/git']))).toEqual({ path: '/usr/local/bin/git' });
  });

  it('treats a symlink to the stub as the stub', async () => {
    const r = await resolveGitBinary('/Users/alex/bin:/usr/bin', {
      ...fs(['/Users/alex/bin/git', '/usr/bin/git'], { '/Users/alex/bin/git': '/usr/bin/git' }), developerToolsInstalled: async () => true,
    });
    expect(r).toEqual({ path: '/Users/alex/bin/git' });
  });

  it('uses the stub when the developer tools are installed, and explains when they are not', async () => {
    expect(await resolveGitBinary('/usr/bin:/bin', { ...fs(['/usr/bin/git']), developerToolsInstalled: async () => true })).toEqual({ path: '/usr/bin/git' });
    const missing = await resolveGitBinary('/usr/bin:/bin', { ...fs(['/usr/bin/git']), developerToolsInstalled: async () => false });
    expect(missing.path).toBe('/usr/bin/git');
    expect(missing.notice).toMatch(/installer stub.*xcode-select --install/);
    const none = await resolveGitBinary('/bin', { ...fs([]), developerToolsInstalled: async () => { throw new Error('no xcode-select'); } });
    expect(none.path).toBe('git');
    expect(none.notice).toMatch(/not found/);
  });
});
