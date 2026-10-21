// claude/projectCommands (ARCHITECTURE §5.5, TF 5.6): the folders CLI 2.1.273 reads a project's commands and skills from (the walk to the git
// root, never $HOME, a worktree's fallback to its main checkout's commands), the change signature, and the per-profile cache over the
// commands probe (shared, refreshed only when something that decides the list changed, a failure retried after 30 s).
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SlashCommandInfo } from '@shared/models';
import type { probeCommands } from '../../../../src/main/claude/probe';
import { COMMANDS_RETRY_MS, commandFolders, contentSignature, ProjectCommands } from '../../../../src/main/claude/projectCommands';
import { makeGitFixture, type GitFixture } from '../git/gitFixture';

let fx: GitFixture;
let root: string;
let home: string;

const mk = (...parts: string[]) => {
  const dir = path.join(...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};

beforeEach(() => {
  fx = makeGitFixture('muxcode-cmds-');
  root = fs.realpathSync(fx.dir);
  home = mk(root, 'home-alex');
});
afterEach(() => fx.cleanup());

describe('commandFolders', () => {
  it('walks from the cwd to the git root, nearest first, keeping folders with .claude/commands or .claude/skills', async () => {
    const repo = mk(home, 'Projects', 'harbor');
    mk(repo, '.git');
    const app = mk(repo, 'packages', 'app');
    mk(repo, '.claude', 'commands');
    mk(app, '.claude', 'skills');
    mk(repo, 'packages', '.claude', 'agents');                 // neither commands nor skills
    mk(home, 'Projects', '.claude', 'commands');              // above the git root
    expect(await commandFolders(app, home)).toEqual({ dirs: [app, repo] });
    expect(await commandFolders(repo, home)).toEqual({ dirs: [repo] });
  });

  it('outside a repository: up to the folder below home (home itself never counts); home as the cwd reads nothing', async () => {
    const tempo = mk(home, 'Projects', 'tempo');
    const src = mk(tempo, 'src');
    mk(tempo, '.claude', 'commands');
    mk(home, 'Projects', '.claude', 'skills');
    mk(home, '.claude', 'commands');
    expect(await commandFolders(src, home)).toEqual({ dirs: [tempo, path.join(home, 'Projects')] });
    expect(await commandFolders(home, home)).toEqual({ dirs: [] });
    const outside = mk(root, 'Volumes', 'work', 'tempo');
    mk(root, 'Volumes', 'work', '.claude', 'commands');
    expect(await commandFolders(outside, home)).toEqual({ dirs: [path.join(root, 'Volumes', 'work')] });   // not under home: up to "/"
  });

  it('follows the real path of a linked cwd and of home', async () => {
    const repo = mk(home, 'Projects', 'harbor');
    mk(repo, '.git');
    mk(repo, '.claude', 'commands');
    const link = path.join(root, 'harbor-link');
    fs.symlinkSync(repo, link, 'dir');
    const homeLink = path.join(root, 'home-link');
    fs.symlinkSync(home, homeLink, 'dir');
    expect(await commandFolders(link, homeLink)).toEqual({ dirs: [repo] });
  });

  it("a linked worktree without .claude/commands reads its main checkout's commands (not its skills); its own commands win", async () => {
    const main = fx.initRepo('home-alex/Projects/delta', { 'README.md': '# Delta\n' });
    write(path.join(main, '.claude', 'commands', 'ops', 'restart.md'), 'Restart\n');   // untracked: the worktree has no copy
    mk(main, '.claude', 'skills', 'deploy');
    const wt = path.join(home, '.muxcode', 'worktrees', 'delta', 'feat-a');
    fx.git(main, ['worktree', 'add', '-q', '-b', 'feat-a', wt]);
    const mainCommands = path.join(main, '.claude', 'commands');
    expect(await commandFolders(wt, home)).toEqual({ dirs: [], mainCommands });
    mk(wt, '.claude', 'skills', 'lint');
    expect(await commandFolders(wt, home)).toEqual({ dirs: [wt], mainCommands });       // own skills: still the main checkout's commands
    mk(wt, '.claude', 'commands');
    expect(await commandFolders(wt, home)).toEqual({ dirs: [wt] });                     // own (even empty) commands folder: no fallback
    expect(await commandFolders(main, home)).toEqual({ dirs: [main] });
  });

  it('no fallback for a .git file that is not a worktree (a submodule) or a worktree whose main checkout has no commands', async () => {
    const sub = mk(home, 'Projects', 'harbor', 'vendor', 'lib');
    write(path.join(sub, '.git'), 'gitdir: ../../.git/modules/lib\n');
    mk(home, 'Projects', 'harbor', '.git', 'modules', 'lib');
    mk(home, 'Projects', 'harbor', '.claude', 'commands');
    expect(await commandFolders(sub, home)).toEqual({ dirs: [] });

    const main = fx.initRepo('home-alex/Projects/echo', { 'README.md': '# Echo\n' });
    const wt = path.join(home, '.muxcode', 'worktrees', 'echo', 'feat-b');
    fx.git(main, ['worktree', 'add', '-q', '-b', 'feat-b', wt]);
    expect(await commandFolders(wt, home)).toEqual({ dirs: [] });
  });
});

describe('contentSignature', () => {
  it('changes when a file below a path is added, edited or removed, or a path appears; stays for the same contents', async () => {
    const commands = path.join(root, 'p', '.claude', 'commands');
    const skills = path.join(root, 'p', '.claude', 'skills');
    const empty = await contentSignature([commands, skills]);
    expect(await contentSignature([commands, skills])).toBe(empty);
    mk(commands);
    const withDir = await contentSignature([commands, skills]);
    expect(withDir).not.toBe(empty);
    const file = write(path.join(commands, 'fe', 'build.md'), 'Build\n');
    const withFile = await contentSignature([commands, skills]);
    expect(withFile).not.toBe(withDir);
    expect(await contentSignature([commands, skills])).toBe(withFile);
    fs.writeFileSync(file, 'Build the front end\n');
    fs.utimesSync(file, new Date(2026, 8, 17, 10), new Date(2026, 8, 17, 10));
    const edited = await contentSignature([commands, skills]);
    expect(edited).not.toBe(withFile);
    fs.rmSync(file);
    expect(await contentSignature([commands, skills])).not.toBe(edited);
    expect(await contentSignature([skills, commands])).not.toBe(await contentSignature([commands, skills]));
  });
});

describe('ProjectCommands', () => {
  const LIST: SlashCommandInfo[] = [{ name: 'berth-report', description: 'Berth report for a week (project)' }, { name: 'compact', aliases: ['summarise'] }];
  let calls: Parameters<typeof probeCommands>[0][];
  let answer: () => Promise<Awaited<ReturnType<typeof probeCommands>>>;
  let clock: number;

  const catalog = () => new ProjectCommands({
    binary: () => '/Applications/Claude.app/claude', baseEnv: () => ({ PATH: '/usr/bin', HOME: '/Users/alex' }), home,
    probeCwd: mk(root, 'userData', 'probe'), linksDir: path.join(root, 'userData', 'command-links'), now: () => clock,
    probe: async (o) => {
      calls.push(o);
      return answer();
    },
  });

  beforeEach(() => {
    calls = [];
    clock = 1_000_000;
    answer = async () => ({ ok: true, durationMs: 5, commands: LIST });
  });

  it('probes once per profile and set of project folders from the neutral folder, and shares the list', async () => {
    const repo = mk(home, 'Projects', 'harbor');
    mk(repo, '.git');
    mk(repo, 'src');
    write(path.join(repo, '.claude', 'commands', 'berth-report.md'), '# Berth report for a week\n');
    const c = catalog();
    const personal = { configDir: null };
    const work = { configDir: path.join(home, '.claude-work') };

    expect(await c.list(personal, repo)).toEqual(LIST);
    expect(calls).toEqual([{ binary: '/Applications/Claude.app/claude', configDir: null, baseEnv: { PATH: '/usr/bin', HOME: home }, cwd: path.join(root, 'userData', 'probe'), addDirs: [repo] }]);
    expect(await c.list(personal, repo)).toEqual(LIST);
    expect(await c.list(personal, path.join(repo, 'src'))).toEqual(LIST);        // same folders: the same list
    expect(calls).toHaveLength(1);
    await c.list(work, repo);                                                    // another profile
    expect(calls.map((x) => x.configDir)).toEqual([null, work.configDir]);

    const listed = (await c.list(personal, repo))!;
    listed[1]!.aliases!.push('mutated');
    expect((await c.list(personal, repo))![1]).toEqual({ name: 'compact', aliases: ['summarise'] });   // callers get copies
  });

  it('never probes for a Grok account (its null is ~/.grok, not the default Claude profile, ARCHITECTURE §2e)', async () => {
    const repo = mk(home, 'Projects', 'harbor');
    mk(repo, '.git');
    write(path.join(repo, '.claude', 'commands', 'berth-report.md'), '# Berth report for a week\n');
    const c = catalog();
    expect(await c.list({ configDir: null, provider: 'grok' }, repo)).toBeUndefined();
    expect(await c.list({ configDir: path.join(home, '.grok-team'), provider: 'grok' }, repo)).toBeUndefined();
    expect(calls).toEqual([]);
    expect(await c.list({ configDir: null }, repo)).toEqual(LIST);
    expect(calls).toHaveLength(1);
  });

  it("probes again once a command, a skill or the profile's commands change; concurrent calls share one probe", async () => {
    const repo = mk(home, 'Projects', 'harbor');
    mk(repo, '.git');
    const c = catalog();
    const personal = { configDir: null };
    await Promise.all([c.list(personal, repo), c.list(personal, repo), c.list(personal, repo)]);
    expect(calls.map((x) => x.addDirs)).toEqual([[]]);
    write(path.join(repo, '.claude', 'commands', 'berth-report.md'), 'Berth\n');   // a new project folder
    await c.list(personal, repo);
    write(path.join(repo, '.claude', 'skills', 'deploy', 'SKILL.md'), '---\nname: ship-it\n---\n');   // same folders, new contents
    await c.list(personal, repo);
    write(path.join(home, '.claude', 'commands', 'standup.md'), 'Standup\n');         // the default profile's own commands
    await c.list(personal, repo);
    await c.list(personal, repo);
    expect(calls.map((x) => x.addDirs)).toEqual([[], [repo], [repo], [repo]]);
  });

  it('a failed probe answers undefined and is retried after 30 s, or at once when files change', async () => {
    const repo = mk(home, 'Projects', 'harbor');
    mk(repo, '.git');
    const c = catalog();
    const personal = { configDir: null };
    answer = async () => ({ ok: false, durationMs: 5, error: 'probe timed out after 20000 ms' });
    expect(await c.list(personal, repo)).toBeUndefined();
    clock += COMMANDS_RETRY_MS - 1;
    expect(await c.list(personal, repo)).toBeUndefined();
    expect(calls).toHaveLength(1);
    answer = async () => {
      throw new Error('spawn failed');
    };
    clock += 1;
    expect(await c.list(personal, repo)).toBeUndefined();
    expect(calls).toHaveLength(2);
    answer = async () => ({ ok: true, durationMs: 5, commands: LIST });
    write(path.join(repo, '.claude', 'commands', 'berth-report.md'), 'Berth\n');
    expect(await c.list(personal, repo)).toEqual(LIST);
    expect(calls).toHaveLength(3);
    // A folder without project commands (even a missing one) shares the profile-only list — and its failure, until the retry.
    expect(await c.list(personal, '/nonexistent/folder')).toBeUndefined();
    clock += COMMANDS_RETRY_MS;
    expect(await c.list(personal, '/nonexistent/folder')).toEqual(LIST);
    expect(calls.map((x) => x.addDirs)).toEqual([[], [], [repo], []]);
  });

  it("a worktree's probe gets a linked folder that carries only the main checkout's commands", async () => {
    const main = fx.initRepo('home-alex/Projects/delta', { 'README.md': '# Delta\n' });
    write(path.join(main, '.claude', 'commands', 'ops', 'restart.md'), 'Restart\n');
    const wt = path.join(home, '.muxcode', 'worktrees', 'delta', 'feat-a');
    fx.git(main, ['worktree', 'add', '-q', '-b', 'feat-a', wt]);
    const c = catalog();
    expect(await c.list({ configDir: null }, wt)).toEqual(LIST);
    const [linkDir] = calls[0]!.addDirs;
    expect(path.dirname(linkDir!)).toBe(path.join(root, 'userData', 'command-links'));
    expect(fs.readdirSync(path.join(linkDir!, '.claude'))).toEqual(['commands']);
    expect(fs.readlinkSync(path.join(linkDir!, '.claude', 'commands'))).toBe(path.join(main, '.claude', 'commands'));
    expect(fs.readdirSync(path.join(linkDir!, '.claude', 'commands', 'ops'))).toEqual(['restart.md']);
    fs.rmSync(path.join(linkDir!, '.claude', 'commands'));                               // a link removed meanwhile is made again
    write(path.join(main, '.claude', 'commands', 'ops', 'deploy.md'), 'Deploy\n');
    await c.list({ configDir: null }, wt);
    expect(calls.map((x) => x.addDirs)).toEqual([[linkDir], [linkDir]]);
    expect(fs.readdirSync(path.join(linkDir!, '.claude', 'commands', 'ops')).sort()).toEqual(['deploy.md', 'restart.md']);
  });
});
