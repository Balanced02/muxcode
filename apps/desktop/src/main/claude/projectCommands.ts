// Project commands for the composer's "/" menu while a session has no running process (docs/ARCHITECTURE.md §5.5, TF 5.6). A CLI started in
// a project lists its .claude/commands and .claude/skills in initialize.commands, but starting there also runs the project's hooks, plugins
// and MCP servers. So ProjectCommands works out the folders the CLI would read for a cwd (commandFolders), lists the commands with
// probeCommands (the neutral probe folder + an --add-dir per folder, hooks off) and keeps each list until one of those folders, or the
// profile's own commands, skills, settings or plugins, changes.

import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Account, SlashCommandInfo } from '@shared/models';
import { providerOf } from '@shared/providers';
import { probeCommands } from './probe';

export interface CommandFolders {
  /** Folders whose .claude/commands or .claude/skills the CLI reads for the cwd, nearest first: each becomes an --add-dir. */
  dirs: string[];
  /** A linked git worktree with no .claude/commands of its own reads its main checkout's instead (commands only, not skills): that folder. */
  mainCommands?: string;
}

export interface ProjectCommandsOptions {
  binary: () => string;
  baseEnv: () => Record<string, string | undefined>;
  home: string;
  /** The neutral probe folder (paths.probeDir()). */
  probeCwd: string;
  /** App-owned folder for the links that bring a main checkout's commands to a worktree's probe (<userData>/command-links). */
  linksDir: string;
  probe?: typeof probeCommands;   // injectable for tests
  now?: () => number;
}

/** After a failed probe the menu falls back (to the account's probed list) for this long before a probe is tried again, unless files change. */
export const COMMANDS_RETRY_MS = 30_000;
/** How deep, and over how many entries per folder, a change is looked for (a command's namespace folders, a skill's SKILL.md). */
const SIGNATURE_DEPTH = 4;
const SIGNATURE_MAX_ENTRIES = 500;
/** In the profile (the config dir, or ~/.claude for the default account): what else decides the list. */
const PROFILE_PATHS = ['commands', 'skills', 'settings.json', path.join('plugins', 'installed_plugins.json')];

const isDir = (p: string) => fsp.stat(p).then((s) => s.isDirectory(), () => false);
const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const copy = (list: SlashCommandInfo[] | undefined) => list?.map((c) => ({ ...c, ...(c.aliases ? { aliases: [...c.aliases] } : {}) }));

/**
 * The folders CLI 2.1.273 reads project commands and skills from for `cwd` (TF 5.6, verified): the cwd (its real path) and each parent up to
 * the nearest git root, inclusive; outside a repository up to the folder below `home` (home itself never counts), or up to "/" when the
 * cwd is not under home. When none of them has .claude/commands and the git root is a linked worktree, the main checkout's
 * .claude/commands is read (its skills are not).
 */
export async function commandFolders(cwd: string, home: string): Promise<CommandFolders> {
  const start = await fsp.realpath(cwd).catch(() => path.resolve(cwd));
  const homeDir = await fsp.realpath(home).catch(() => path.resolve(home));
  const underHome = inside(start, homeDir);
  const walked: string[] = [];
  let gitRoot: string | undefined;
  for (let dir = start; !(underHome && dir === homeDir);) {
    walked.push(dir);
    if (await fsp.stat(path.join(dir, '.git')).then(() => true, () => false)) {
      gitRoot = dir;
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const out: CommandFolders = { dirs: [] };
  let ownCommands = false;
  for (const dir of walked) {
    const [commands, skills] = await Promise.all([isDir(path.join(dir, '.claude', 'commands')), isDir(path.join(dir, '.claude', 'skills'))]);
    if (commands) ownCommands = true;
    if (commands || skills) out.dirs.push(dir);
  }
  if (!ownCommands && gitRoot) {
    const main = await mainCheckout(gitRoot);
    const commands = main && path.join(main, '.claude', 'commands');
    if (commands && (await isDir(commands))) out.mainCommands = commands;
  }
  return out;
}

/** A linked worktree's main checkout: its .git is a file naming <main>/.git/worktrees/<name>, whose commondir leads back to <main>/.git. */
async function mainCheckout(root: string): Promise<string | undefined> {
  const dotGit = path.join(root, '.git');
  if (!(await fsp.stat(dotGit).then((s) => s.isFile(), () => false))) return undefined;
  const gitDir = /^gitdir:\s*(.+?)\s*$/m.exec(await fsp.readFile(dotGit, 'utf8').catch(() => ''))?.[1];
  if (!gitDir) return undefined;
  const absGitDir = path.resolve(root, gitDir);
  const common = (await fsp.readFile(path.join(absGitDir, 'commondir'), 'utf8').catch(() => '')).trim();
  if (!common) return undefined;                                   // a submodule: no commondir
  const commonDir = path.resolve(absGitDir, common);
  return path.basename(commonDir) === '.git' ? path.dirname(commonDir) : undefined;   // a bare repository has no checkout
}

/** A digest of what is at `paths`: whether each exists, and the name, size and modification time of everything below it (bounded). */
export async function contentSignature(paths: string[]): Promise<string> {
  const hash = createHash('sha1');
  for (const root of paths) {
    hash.update(`\n#${root}`);
    let budget = SIGNATURE_MAX_ENTRIES;
    const visit = async (abs: string, rel: string, depth: number): Promise<void> => {
      const st = await fsp.stat(abs).catch(() => undefined);
      if (!st) return void hash.update(`\n${rel}:-`);
      if (!st.isDirectory()) return void hash.update(`\n${rel}:${st.size}:${st.mtimeMs}`);
      hash.update(`\n${rel}/`);
      if (depth >= SIGNATURE_DEPTH) return;
      for (const name of (await fsp.readdir(abs).catch(() => [] as string[])).sort()) {
        if (--budget < 0) return void hash.update('\n…');
        await visit(path.join(abs, name), `${rel}/${name}`, depth + 1);
      }
    };
    await visit(root, '', 0);
  }
  return hash.digest('hex');
}

interface Entry { signature: string; commands?: SlashCommandInfo[]; pending?: Promise<SlashCommandInfo[] | undefined>; failedAt?: number }

export class ProjectCommands {
  private readonly cache = new Map<string, Entry>();
  private readonly linking = new Map<string, Promise<string>>();
  private readonly now: () => number;

  constructor(private readonly o: ProjectCommandsOptions) {
    this.now = o.now ?? Date.now;
  }

  /**
   * The commands a session of `account` in `cwd` would list, or undefined when they can't be listed now (the caller falls back). One probe
   * per profile and set of project folders, shared by concurrent calls; a later call probes again only once something that decides the
   * list changed (contentSignature), or COMMANDS_RETRY_MS after a failure.
   */
  async list(account: Pick<Account, 'configDir' | 'provider'>, cwd: string): Promise<SlashCommandInfo[] | undefined> {
    // The probe runs `claude` in the account's profile: never for a Grok account, whose null would be read as ~/.claude (§2e).
    if (providerOf(account) !== 'claude') return undefined;
    try {
      const folders = await commandFolders(cwd, this.o.home);
      const profile = account.configDir ?? path.join(this.o.home, '.claude');
      const key = JSON.stringify([account.configDir, folders.dirs, folders.mainCommands ?? null]);
      const signature = await contentSignature([
        ...folders.dirs.flatMap((d) => [path.join(d, '.claude', 'commands'), path.join(d, '.claude', 'skills')]),
        ...(folders.mainCommands ? [folders.mainCommands] : []),
        ...PROFILE_PATHS.map((p) => path.join(profile, p)),
      ]);
      const hit = this.cache.get(key);
      if (hit?.signature === signature) {
        if (hit.commands) return copy(hit.commands);
        if (hit.pending) return copy(await hit.pending);
        if (hit.failedAt !== undefined && this.now() - hit.failedAt < COMMANDS_RETRY_MS) return undefined;
      }
      const entry: Entry = { signature };
      this.cache.set(key, entry);
      entry.pending = this.probe(account.configDir, folders).catch(() => undefined).then((commands) => {
        entry.pending = undefined;
        if (commands) entry.commands = commands;
        else entry.failedAt = this.now();
        return commands;
      });
      return copy(await entry.pending);
    } catch {
      return undefined;
    }
  }

  private async probe(configDir: string | null, folders: CommandFolders): Promise<SlashCommandInfo[] | undefined> {
    const addDirs = [...folders.dirs];
    if (folders.mainCommands) addDirs.push(await this.link(folders.mainCommands));
    const probe = this.o.probe ?? probeCommands;
    const r = await probe({ binary: this.o.binary(), configDir, baseEnv: { ...this.o.baseEnv(), HOME: this.o.home }, cwd: this.o.probeCwd, addDirs });
    return r.ok ? r.commands : undefined;
  }

  /**
   * An --add-dir that brings a main checkout's commands without its skills: <linksDir>/<hash>/.claude/commands, a symlink to them (the CLI
   * lists a linked commands folder like the real one; verified on 2.1.273). Checked before each probe; made again when missing.
   */
  private link(commandsDir: string): Promise<string> {
    const running = this.linking.get(commandsDir);
    if (running) return running;
    const pending = (async () => {
      const dir = path.join(this.o.linksDir, createHash('sha1').update(commandsDir).digest('hex').slice(0, 16));
      const link = path.join(dir, '.claude', 'commands');
      if ((await fsp.readlink(link).catch(() => undefined)) !== commandsDir) {
        await fsp.mkdir(path.dirname(link), { recursive: true });
        await fsp.rm(link, { force: true });
        await fsp.symlink(commandsDir, link, 'dir');
      }
      return dir;
    })().finally(() => this.linking.delete(commandsDir));
    this.linking.set(commandsDir, pending);
    return pending;
  }
}
